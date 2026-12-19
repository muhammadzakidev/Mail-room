import { Job } from "bullmq";
import { and, asc, eq, gt, inArray } from "drizzle-orm";
import pino from "pino";
import { db } from "../db";
import { broadcasts, contacts, emails, suppressions } from "../db/schema";
import { BroadcastJobData } from "../queues/broadcasts";
import { sendQueue } from "../queues/send";

const PAGE_SIZE = 1000;

export async function processBroadcastJob(job: Job<BroadcastJobData>, logger: pino.Logger) {
  const { broadcastId } = job.data;
  const log = logger.child({
    jobId: job.id,
    queue: "broadcasts",
    attempt: job.attemptsMade + 1,
    broadcastId,
  });

  const [broadcast] = await db
    .select()
    .from(broadcasts)
    .where(eq(broadcasts.id, broadcastId))
    .limit(1);

  if (!broadcast) {
    log.warn("Broadcast not found, skipping");
    return;
  }

  if (broadcast.status === "sent") {
    log.info("Broadcast already sent, skipping");
    return;
  }

  await db
    .update(broadcasts)
    .set({ status: "sending" })
    .where(eq(broadcasts.id, broadcastId));

  let cursor = broadcast.cursor;
  let totalQueued = broadcast.sentCount;

  while (true) {
    // Keyset pagination: fetch next 1,000 subscribed contacts
    const whereClause = cursor
      ? and(
          eq(contacts.audienceId, broadcast.audienceId),
          eq(contacts.status, "subscribed"),
          gt(contacts.id, cursor)
        )
      : and(
          eq(contacts.audienceId, broadcast.audienceId),
          eq(contacts.status, "subscribed")
        );

    const page = await db
      .select()
      .from(contacts)
      .where(whereClause)
      .orderBy(asc(contacts.id))
      .limit(PAGE_SIZE);

    if (page.length === 0) {
      break;
    }

    // Filter out suppressed addresses for this account
    const pageEmails = page.map((c) => c.email.toLowerCase());
    const suppressedRows = await db
      .select({ email: suppressions.email })
      .from(suppressions)
      .where(
        and(eq(suppressions.accountId, broadcast.accountId), inArray(suppressions.email, pageEmails))
      );
    const suppressedSet = new Set(suppressedRows.map((r) => r.email));

    const eligible = page.filter((c) => !suppressedSet.has(c.email.toLowerCase()));

    if (eligible.length > 0) {
      // Insert email rows first (idempotent via UNIQUE(broadcast_id, contact_id))
      const inserted = await db
        .insert(emails)
        .values(
          eligible.map((contact) => ({
            accountId: broadcast.accountId,
            broadcastId: broadcast.id,
            contactId: contact.id,
            templateId: broadcast.templateId,
            from: broadcast.from,
            to: contact.email.toLowerCase(),
            subject: "",
            variables: {
              first_name: contact.firstName ?? "",
              email: contact.email,
            },
            status: "queued",
          }))
        )
        .onConflictDoNothing()
        .returning({ id: emails.id, contactId: emails.contactId });

      // Enqueue send jobs with deterministic jobId: bc-{broadcastId}-{contactId}
      if (inserted.length > 0) {
        await sendQueue.addBulk(
          inserted.map((row) => ({
            name: "send-email",
            data: { emailId: row.id },
            opts: { jobId: `bc-${broadcast.id}-${row.contactId}` },
          }))
        );
        totalQueued += inserted.length;
      }
    }

    // Save cursor after each page so a restarted worker resumes cleanly
    cursor = page[page.length - 1].id;
    await db
      .update(broadcasts)
      .set({ cursor, sentCount: totalQueued })
      .where(eq(broadcasts.id, broadcastId));

    log.info({ pageSize: page.length, eligible: eligible.length, totalQueued }, "Broadcast fan-out page done");
  }

  await db
    .update(broadcasts)
    .set({ status: "sent", sentCount: totalQueued })
    .where(eq(broadcasts.id, broadcastId));

  log.info({ totalQueued }, "Broadcast fan-out completed");
}
