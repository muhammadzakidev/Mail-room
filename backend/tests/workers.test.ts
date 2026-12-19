import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import pino from "pino";
import { db, pool } from "../src/db";
import {
  accounts,
  audiences,
  broadcasts,
  contacts,
  emails,
  emailEvents,
  imports,
  suppressions,
  templates,
  webhooks,
  webhookDeliveries,
} from "../src/db/schema";
import { redis } from "../src/lib/redis";
import { processImportJob } from "../src/workers/imports";
import { processBroadcastJob } from "../src/workers/broadcasts";
import { processEventJob } from "../src/workers/events";
import { processMaintenanceJob } from "../src/workers/maintenance";

const logger = pino({ level: "silent" });

function fakeJob<T>(data: T) {
  return {
    id: "test-job-1",
    data,
    attemptsMade: 0,
    updateProgress: async () => {},
  } as never;
}

describe("Mailroom job handlers (integration with real Postgres & Redis)", () => {
  afterAll(async () => {
    await redis.quit();
    await pool.end();
  });

  it("imports a CSV and reports invalid rows", async () => {
    const [acc] = await db.insert(accounts).values({ name: "Test Import" }).returning();
    const [aud] = await db.insert(audiences).values({ accountId: acc.id, name: "CSV List" }).returning();

    const tmpCsv = path.join(os.tmpdir(), `test-${Date.now()}.csv`);
    fs.writeFileSync(
      tmpCsv,
      "email,first_name,status\na@example.com,Alice,subscribed\nbad-email,Bob,subscribed\nc@example.com,Carol,unsubscribed\n"
    );

    const [imp] = await db
      .insert(imports)
      .values({ audienceId: aud.id, filePath: tmpCsv })
      .returning();

    await processImportJob(fakeJob({ importId: imp.id }), logger);

    const [updated] = await db.select().from(imports).where(eq(imports.id, imp.id));
    expect(updated.status).toBe("completed");
    expect(updated.totalRows).toBe(3);
    expect(updated.invalidRows).toBe(1);

    const importedContacts = await db.select().from(contacts).where(eq(contacts.audienceId, aud.id));
    expect(importedContacts.length).toBe(2);

    fs.unlinkSync(tmpCsv);
  });

  it("fans out a broadcast skipping unsubscribed and suppressed contacts", async () => {
    const [acc] = await db.insert(accounts).values({ name: "Test Broadcast" }).returning();
    const [aud] = await db.insert(audiences).values({ accountId: acc.id, name: "BC List" }).returning();
    const [tpl] = await db
      .insert(templates)
      .values({ accountId: acc.id, name: "Promo", subject: "Hi", html: "<p>Hi</p>" })
      .returning();

    await db.insert(contacts).values([
      { audienceId: aud.id, email: "ok@example.com", firstName: "Ok", status: "subscribed" },
      { audienceId: aud.id, email: "unsub@example.com", firstName: "No", status: "unsubscribed" },
      { audienceId: aud.id, email: "sup@example.com", firstName: "Sup", status: "subscribed" },
    ]);

    await db.insert(suppressions).values({
      accountId: acc.id,
      email: "sup@example.com",
      reason: "bounce",
    });

    const [bc] = await db
      .insert(broadcasts)
      .values({
        accountId: acc.id,
        audienceId: aud.id,
        templateId: tpl.id,
        from: "news@mailroom.test",
      })
      .returning();

    await processBroadcastJob(fakeJob({ broadcastId: bc.id }), logger);

    const [doneBc] = await db.select().from(broadcasts).where(eq(broadcasts.id, bc.id));
    expect(doneBc.status).toBe("sent");
    expect(doneBc.sentCount).toBe(1);

    const bcEmails = await db.select().from(emails).where(eq(emails.broadcastId, bc.id));
    expect(bcEmails.length).toBe(1);
    expect(bcEmails[0].to).toBe("ok@example.com");
  });

  it("records tracking events and creates matching webhook deliveries", async () => {
    const [acc] = await db.insert(accounts).values({ name: "Test Events" }).returning();
    const [email] = await db
      .insert(emails)
      .values({ accountId: acc.id, from: "a@mailroom.test", to: "b@example.com", subject: "Hi" })
      .returning();

    const [hook] = await db
      .insert(webhooks)
      .values({
        accountId: acc.id,
        url: "http://webhook-sink:4000/webhook",
        secret: "whsec_test",
        eventTypes: ["email.opened"],
      })
      .returning();

    await processEventJob(fakeJob({ emailId: email.id, type: "opened", metadata: {} }), logger);

    const evs = await db.select().from(emailEvents).where(eq(emailEvents.emailId, email.id));
    expect(evs.length).toBe(1);
    expect(evs[0].type).toBe("opened");

    const deliveries = await db
      .select()
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.webhookId, hook.id));
    expect(deliveries.length).toBe(1);
  });

  it("runs nightly maintenance rollup without errors", async () => {
    await expect(
      processMaintenanceJob(fakeJob({ task: "nightly-cleanup" }), logger)
    ).resolves.toBeUndefined();
  });
});
