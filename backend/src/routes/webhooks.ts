import crypto from "crypto";
import { FastifyInstance } from "fastify";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { webhooks, webhookDeliveries } from "../db/schema";
import { requireApiKey } from "../middleware/auth";

const createWebhookSchema = z.object({
  url: z.string().url(),
  eventTypes: z
    .array(z.enum(["email.sent", "email.bounced", "email.opened", "email.clicked"]))
    .min(1),
});

export async function webhookRoutes(app: FastifyInstance) {
  // Register a webhook endpoint (returns signing secret)
  app.post("/v1/webhooks", { preHandler: requireApiKey }, async (request, reply) => {
    const parsed = createWebhookSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    const secret = `whsec_${crypto.randomBytes(24).toString("hex")}`;

    const [created] = await db
      .insert(webhooks)
      .values({
        accountId: request.accountId,
        url: parsed.data.url,
        secret,
        eventTypes: parsed.data.eventTypes,
      })
      .returning();

    return reply.code(201).send(created);
  });

  // List webhooks for the account
  app.get("/v1/webhooks", { preHandler: requireApiKey }, async (request, reply) => {
    const rows = await db
      .select({
        id: webhooks.id,
        url: webhooks.url,
        eventTypes: webhooks.eventTypes,
        createdAt: webhooks.createdAt,
      })
      .from(webhooks)
      .where(eq(webhooks.accountId, request.accountId));

    return reply.send({ data: rows });
  });

  // Delivery history for a webhook
  app.get<{ Params: { id: string } }>(
    "/v1/webhooks/:id/deliveries",
    { preHandler: requireApiKey },
    async (request, reply) => {
      const [hook] = await db
        .select({ id: webhooks.id })
        .from(webhooks)
        .where(and(eq(webhooks.id, request.params.id), eq(webhooks.accountId, request.accountId)))
        .limit(1);

      if (!hook) {
        return reply.code(404).send({ error: "Webhook not found" });
      }

      const rows = await db
        .select()
        .from(webhookDeliveries)
        .where(eq(webhookDeliveries.webhookId, hook.id))
        .orderBy(desc(webhookDeliveries.createdAt))
        .limit(100);

      return reply.send({ data: rows });
    }
  );
}
