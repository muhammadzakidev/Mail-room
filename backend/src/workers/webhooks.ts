import { Job } from "bullmq";
import { eq } from "drizzle-orm";
import pino from "pino";
import { db } from "../db";
import { emailEvents, webhooks, webhookDeliveries } from "../db/schema";
import { signWebhookBody } from "../lib/webhooks";
import { WebhookJobData } from "../queues/webhooks";

export async function processWebhookJob(job: Job<WebhookJobData>, logger: pino.Logger) {
  const { deliveryId } = job.data;
  const log = logger.child({
    jobId: job.id,
    queue: "webhooks",
    attempt: job.attemptsMade + 1,
    deliveryId,
  });

  const [delivery] = await db
    .select()
    .from(webhookDeliveries)
    .where(eq(webhookDeliveries.id, deliveryId))
    .limit(1);

  if (!delivery || delivery.status === "delivered") {
    return;
  }

  const [hook] = await db
    .select()
    .from(webhooks)
    .where(eq(webhooks.id, delivery.webhookId))
    .limit(1);

  const [event] = await db
    .select()
    .from(emailEvents)
    .where(eq(emailEvents.id, delivery.eventId))
    .limit(1);

  if (!hook || !event) {
    log.warn("Webhook or event not found, skipping");
    return;
  }

  const payload = JSON.stringify({
    id: event.id,
    type: `email.${event.type}`,
    created_at: event.createdAt.toISOString(),
    data: {
      email_id: event.emailId,
      ...(event.metadata ?? {}),
    },
  });

  const signature = signWebhookBody(payload, hook.secret);
  const attemptCount = delivery.attempts + 1;

  let responseCode: number | null = null;
  try {
    const res = await fetch(hook.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-mailroom-signature": signature,
      },
      body: payload,
      signal: AbortSignal.timeout(10_000),
    });
    responseCode = res.status;

    if (res.ok) {
      await db
        .update(webhookDeliveries)
        .set({
          status: "delivered",
          attempts: attemptCount,
          lastResponseCode: responseCode,
          updatedAt: new Date(),
        })
        .where(eq(webhookDeliveries.id, deliveryId));

      log.info({ url: hook.url, responseCode }, "Webhook delivered");
      return;
    }

    // Non-2xx -> record attempt and throw so BullMQ retries
    await db
      .update(webhookDeliveries)
      .set({
        status: "failed",
        attempts: attemptCount,
        lastResponseCode: responseCode,
        updatedAt: new Date(),
      })
      .where(eq(webhookDeliveries.id, deliveryId));

    throw new Error(`Webhook endpoint returned HTTP ${responseCode}`);
  } catch (err) {
    if (responseCode === null) {
      await db
        .update(webhookDeliveries)
        .set({
          status: "failed",
          attempts: attemptCount,
          lastResponseCode: 0,
          updatedAt: new Date(),
        })
        .where(eq(webhookDeliveries.id, deliveryId));
    }
    throw err;
  }
}
