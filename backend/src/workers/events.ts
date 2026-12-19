import { Job } from "bullmq";
import { eq } from "drizzle-orm";
import pino from "pino";
import { db } from "../db";
import { emails, emailEvents } from "../db/schema";
import { enqueueWebhooksForEvent } from "../lib/webhooks";
import { EventJobData } from "../queues/events";

export async function processEventJob(job: Job<EventJobData>, logger: pino.Logger) {
  const { emailId, type, metadata } = job.data;
  const log = logger.child({
    jobId: job.id,
    queue: "events",
    attempt: job.attemptsMade + 1,
    emailId,
    type,
  });

  const [event] = await db
    .insert(emailEvents)
    .values({
      emailId,
      type,
      metadata: metadata ?? null,
    })
    .returning();

  // Enqueue matching webhooks for opened / clicked
  if (type === "opened" || type === "clicked") {
    const [email] = await db
      .select({ accountId: emails.accountId })
      .from(emails)
      .where(eq(emails.id, emailId))
      .limit(1);

    if (email) {
      await enqueueWebhooksForEvent(email.accountId, event.id, `email.${type}`);
    }
  }

  log.info("Recorded email event");
}
