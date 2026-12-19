import crypto from "crypto";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { webhooks, webhookDeliveries } from "../db/schema";
import { webhooksQueue } from "../queues/webhooks";

export function signWebhookBody(rawBody: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
}

// Find all webhooks for an account subscribed to this event type and enqueue deliveries
export async function enqueueWebhooksForEvent(
  accountId: string,
  eventId: string,
  eventType: string // e.g. "email.sent", "email.bounced", "email.opened", "email.clicked"
) {
  const hooks = await db
    .select()
    .from(webhooks)
    .where(eq(webhooks.accountId, accountId));

  const matching = hooks.filter((h) => h.eventTypes.includes(eventType));
  if (matching.length === 0) return;

  const inserted = await db
    .insert(webhookDeliveries)
    .values(
      matching.map((hook) => ({
        webhookId: hook.id,
        eventId,
        status: "pending",
        attempts: 0,
      }))
    )
    .returning({ id: webhookDeliveries.id });

  await webhooksQueue.addBulk(
    inserted.map((row) => ({
      name: "deliver-webhook",
      data: { deliveryId: row.id },
      opts: { jobId: `wh-${row.id}` },
    }))
  );
}
