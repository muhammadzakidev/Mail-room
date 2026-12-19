import { Job } from "bullmq";
import { and, count, eq, lt } from "drizzle-orm";
import pino from "pino";
import { db } from "../db";
import { broadcasts, emails, emailEvents } from "../db/schema";
import { MaintenanceJobData } from "../queues/maintenance";

export async function processMaintenanceJob(job: Job<MaintenanceJobData>, logger: pino.Logger) {
  const log = logger.child({
    jobId: job.id,
    queue: "maintenance",
    attempt: job.attemptsMade + 1,
  });

  // 1. Roll up sent_count on broadcasts
  const allBroadcasts = await db.select({ id: broadcasts.id }).from(broadcasts);
  for (const bc of allBroadcasts) {
    const [row] = await db
      .select({ value: count() })
      .from(emails)
      .where(and(eq(emails.broadcastId, bc.id), eq(emails.status, "sent")));

    await db
      .update(broadcasts)
      .set({ sentCount: row?.value ?? 0 })
      .where(eq(broadcasts.id, bc.id));
  }

  // 2. Delete email_events older than 30 days
  const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  await db.delete(emailEvents).where(lt(emailEvents.createdAt, cutoff));

  log.info({ broadcastsRolledUp: allBroadcasts.length }, "Nightly maintenance completed");
}
