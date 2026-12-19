import { Worker, Job, UnrecoverableError } from "bullmq";
import { and, eq } from "drizzle-orm";
import Handlebars from "handlebars";
import pino from "pino";
import { config } from "./config";
import { db, pool } from "./db";
import { emails, emailEvents, suppressions, templates } from "./db/schema";
import { mailer } from "./lib/mailer";
import { redis } from "./lib/redis";
import { signToken } from "./lib/tokens";
import { enqueueWebhooksForEvent } from "./lib/webhooks";
import { SendJobData } from "./queues/send";
import { ImportJobData } from "./queues/imports";
import { BroadcastJobData } from "./queues/broadcasts";
import { EventJobData } from "./queues/events";
import { WebhookJobData } from "./queues/webhooks";
import { MaintenanceJobData, maintenanceQueue } from "./queues/maintenance";
import { processImportJob } from "./workers/imports";
import { processBroadcastJob } from "./workers/broadcasts";
import { processEventJob } from "./workers/events";
import { processWebhookJob } from "./workers/webhooks";
import { processMaintenanceJob } from "./workers/maintenance";

const logger = pino({ level: "info" });

// Rewrite links for click tracking, append open pixel, and append unsubscribe link for broadcasts
function addTrackingToHtml(
  html: string,
  emailId: string,
  opts: { accountId: string; contactId: string | null; recipient: string; isBroadcast: boolean }
): string {
  // Rewrite <a href="http..."> links to click-redirect URL
  let tracked = html.replace(/href="(https?:\/\/[^"]+)"/gi, (_match, url: string) => {
    const token = signToken({ emailId, url });
    return `href="${config.BASE_URL}/t/c/${token}"`;
  });

  // Append unsubscribe link on broadcast emails
  if (opts.isBroadcast && opts.contactId) {
    const unsubToken = signToken({
      emailId,
      contactId: opts.contactId,
      accountId: opts.accountId,
      email: opts.recipient,
    });
    tracked += `<p style="font-size:12px;color:#666"><a href="${config.BASE_URL}/u/${unsubToken}">Unsubscribe</a></p>`;
  }

  // Append 1x1 open tracking pixel
  const openToken = signToken({ emailId });
  tracked += `<img src="${config.BASE_URL}/t/o/${openToken}.gif" width="1" height="1" alt="" />`;

  return tracked;
}

async function processSendJob(job: Job<SendJobData>) {
  const { emailId } = job.data;
  const log = logger.child({
    jobId: job.id,
    queue: "send",
    attempt: job.attemptsMade + 1,
    emailId,
  });

  // 1. Load fresh email row from Postgres
  const [email] = await db
    .select()
    .from(emails)
    .where(eq(emails.id, emailId))
    .limit(1);

  if (!email) {
    log.warn("Email row not found, skipping");
    return;
  }

  // 2. Idempotency check: never send if already sent or cancelled
  if (email.status === "sent" || email.status === "cancelled") {
    log.info({ status: email.status }, "Email already processed, skipping");
    return;
  }

  const recipient = email.to.toLowerCase();

  // 3. Hard bounce simulation: any @bounce.test address fails permanently
  if (recipient.endsWith("@bounce.test")) {
    log.warn({ to: recipient }, "Hard bounce simulated (bounce.test)");

    await db
      .insert(suppressions)
      .values({
        accountId: email.accountId,
        email: recipient,
        reason: "bounce",
      })
      .onConflictDoNothing();

    await db
      .update(emails)
      .set({ status: "bounced", error: "Hard bounce (bounce.test)" })
      .where(eq(emails.id, emailId));

    const [bouncedEvent] = await db
      .insert(emailEvents)
      .values({
        emailId,
        type: "bounced",
        metadata: { to: recipient, reason: "bounce.test" },
      })
      .returning();

    await enqueueWebhooksForEvent(email.accountId, bouncedEvent.id, "email.bounced");

    throw new UnrecoverableError(`Hard bounce for ${recipient}`);
  }

  // 4. Check suppression list before sending (permanent failure if suppressed)
  const [suppressed] = await db
    .select({ reason: suppressions.reason })
    .from(suppressions)
    .where(and(eq(suppressions.accountId, email.accountId), eq(suppressions.email, recipient)))
    .limit(1);

  if (suppressed) {
    const reason = `Recipient suppressed (${suppressed.reason})`;
    log.warn({ to: recipient }, reason);
    await db
      .update(emails)
      .set({ status: "failed", error: reason })
      .where(eq(emails.id, emailId));

    throw new UnrecoverableError(reason);
  }

  // 5. Mark status as sending
  await db
    .update(emails)
    .set({ status: "sending" })
    .where(eq(emails.id, emailId));

  // 6. Render Handlebars template if templateId is set
  let subject = email.subject;
  let html = email.html ?? undefined;
  const text = email.text ?? undefined;

  if (email.templateId) {
    const [template] = await db
      .select()
      .from(templates)
      .where(eq(templates.id, email.templateId))
      .limit(1);

    if (!template) {
      await db
        .update(emails)
        .set({ status: "failed", error: "Template not found" })
        .where(eq(emails.id, emailId));
      throw new UnrecoverableError(`Template ${email.templateId} not found`);
    }

    const vars = email.variables ?? {};
    subject = Handlebars.compile(template.subject)(vars);
    html = Handlebars.compile(template.html)(vars);
  }

  // 7. Inject open pixel, click redirects, and unsubscribe link into HTML
  if (html) {
    html = addTrackingToHtml(html, emailId, {
      accountId: email.accountId,
      contactId: email.contactId,
      recipient,
      isBroadcast: Boolean(email.broadcastId),
    });
  }

  // 8. Send over SMTP (Mailpit)
  log.info({ to: recipient }, "Sending email via SMTP");
  try {
    await mailer.sendMail({
      from: email.from,
      to: recipient,
      subject,
      html,
      text,
    });
  } catch (err: unknown) {
    const smtpErr = err as { responseCode?: number; message?: string };
    const message = smtpErr.message || "SMTP send error";

    if (smtpErr.responseCode && smtpErr.responseCode >= 500) {
      await db
        .update(emails)
        .set({ status: "failed", error: message })
        .where(eq(emails.id, emailId));
      throw new UnrecoverableError(message);
    }

    await db
      .update(emails)
      .set({ status: "queued", error: message })
      .where(eq(emails.id, emailId));
    throw err;
  }

  // 9. Mark as sent and record event
  const sentAt = new Date();
  await db
    .update(emails)
    .set({ status: "sent", subject, sentAt, error: null })
    .where(eq(emails.id, emailId));

  const [sentEvent] = await db
    .insert(emailEvents)
    .values({
      emailId,
      type: "sent",
      metadata: { to: recipient },
    })
    .returning();

  await enqueueWebhooksForEvent(email.accountId, sentEvent.id, "email.sent");

  log.info({ to: recipient }, "Email sent successfully");
}

const sendWorker = new Worker<SendJobData>("send", processSendJob, {
  connection: redis,
  concurrency: 20,
  stalledInterval: 10_000,
  limiter: { max: 50, duration: 1000 },
});

const importsWorker = new Worker<ImportJobData>(
  "imports",
  (job) => processImportJob(job, logger),
  { connection: redis, concurrency: 2 }
);

const broadcastsWorker = new Worker<BroadcastJobData>(
  "broadcasts",
  (job) => processBroadcastJob(job, logger),
  { connection: redis, concurrency: 2 }
);

const eventsWorker = new Worker<EventJobData>(
  "events",
  (job) => processEventJob(job, logger),
  { connection: redis, concurrency: 5 }
);

const webhooksWorker = new Worker<WebhookJobData>(
  "webhooks",
  (job) => processWebhookJob(job, logger),
  { connection: redis, concurrency: 10 }
);

const maintenanceWorker = new Worker<MaintenanceJobData>(
  "maintenance",
  (job) => processMaintenanceJob(job, logger),
  { connection: redis, concurrency: 1 }
);

// Register repeatable nightly maintenance job (2:00 AM daily)
maintenanceQueue
  .upsertJobScheduler("nightly-maintenance", { pattern: "0 2 * * *" }, {
    name: "nightly-cleanup",
    data: { task: "nightly-cleanup" },
  })
  .catch((err) => logger.error({ err }, "Failed to schedule maintenance job"));

for (const [name, worker] of [
  ["send", sendWorker],
  ["imports", importsWorker],
  ["broadcasts", broadcastsWorker],
  ["events", eventsWorker],
  ["webhooks", webhooksWorker],
  ["maintenance", maintenanceWorker],
] as const) {
  worker.on("failed", (job, err) => {
    logger.error(
      {
        jobId: job?.id,
        queue: name,
        attempt: job ? job.attemptsMade : 0,
        err: err.message,
      },
      "Job failed"
    );
  });
}

logger.info("Mailroom worker started (queues: send, imports, broadcasts, events, webhooks, maintenance)");

let isShuttingDown = false;

async function shutdown(signal: string) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.info(`Received ${signal}, shutting down worker gracefully (max 30s)...`);

  const forceExitTimer = setTimeout(() => {
    logger.error("Graceful shutdown timed out after 30s, forcing exit");
    process.exit(1);
  }, 30_000);
  forceExitTimer.unref();

  try {
    await Promise.all([
      sendWorker.close(),
      importsWorker.close(),
      broadcastsWorker.close(),
      eventsWorker.close(),
      webhooksWorker.close(),
      maintenanceWorker.close(),
      maintenanceQueue.close(),
    ]);
    await redis.quit();
    await pool.end();
    logger.info("Worker shut down cleanly");
    process.exit(0);
  } catch (err) {
    logger.error({ err }, "Error during worker shutdown");
    process.exit(1);
  }
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
