import { FastifyInstance } from "fastify";
import { and, count, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { audiences, broadcasts, emails, emailEvents, templates } from "../db/schema";
import { requireApiKey } from "../middleware/auth";
import { broadcastsQueue } from "../queues/broadcasts";

const createBroadcastSchema = z.object({
  audienceId: z.string().uuid(),
  templateId: z.string().uuid(),
  from: z.string().email(),
});

const sendBroadcastSchema = z
  .object({
    scheduled_at: z.string().datetime().optional(),
  })
  .optional();

export async function broadcastRoutes(app: FastifyInstance) {
  // Create a draft broadcast (201)
  app.post("/v1/broadcasts", { preHandler: requireApiKey }, async (request, reply) => {
    const parsed = createBroadcastSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    // Verify audience and template belong to this account
    const [audience] = await db
      .select({ id: audiences.id })
      .from(audiences)
      .where(and(eq(audiences.id, parsed.data.audienceId), eq(audiences.accountId, request.accountId)))
      .limit(1);

    if (!audience) {
      return reply.code(404).send({ error: "Audience not found" });
    }

    const [template] = await db
      .select({ id: templates.id })
      .from(templates)
      .where(and(eq(templates.id, parsed.data.templateId), eq(templates.accountId, request.accountId)))
      .limit(1);

    if (!template) {
      return reply.code(404).send({ error: "Template not found" });
    }

    const [broadcast] = await db
      .insert(broadcasts)
      .values({
        accountId: request.accountId,
        audienceId: audience.id,
        templateId: template.id,
        from: parsed.data.from,
        status: "draft",
      })
      .returning();

    return reply.code(201).send(broadcast);
  });

  // List broadcasts
  app.get("/v1/broadcasts", { preHandler: requireApiKey }, async (request, reply) => {
    const rows = await db
      .select()
      .from(broadcasts)
      .where(eq(broadcasts.accountId, request.accountId))
      .orderBy(desc(broadcasts.createdAt));

    return reply.send({ data: rows });
  });

  // Start sending a broadcast now or at scheduled_at (202 Accepted)
  app.post<{ Params: { id: string } }>(
    "/v1/broadcasts/:id/send",
    { preHandler: requireApiKey },
    async (request, reply) => {
      const parsed = sendBroadcastSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
      }

      const [broadcast] = await db
        .select()
        .from(broadcasts)
        .where(and(eq(broadcasts.id, request.params.id), eq(broadcasts.accountId, request.accountId)))
        .limit(1);

      if (!broadcast) {
        return reply.code(404).send({ error: "Broadcast not found" });
      }

      if (broadcast.status !== "draft") {
        return reply.code(409).send({ error: `Broadcast is already '${broadcast.status}'` });
      }

      const scheduledAt = parsed.data?.scheduled_at ? new Date(parsed.data.scheduled_at) : null;
      const delay = scheduledAt ? Math.max(0, scheduledAt.getTime() - Date.now()) : 0;
      const nextStatus = delay > 0 ? "scheduled" : "sending";

      await db
        .update(broadcasts)
        .set({ status: nextStatus, scheduledAt })
        .where(eq(broadcasts.id, broadcast.id));

      await broadcastsQueue.add(
        "fan-out-broadcast",
        { broadcastId: broadcast.id },
        {
          jobId: `broadcast-${broadcast.id}`,
          ...(delay > 0 ? { delay } : {}),
        }
      );

      return reply.code(202).send({ id: broadcast.id, status: nextStatus });
    }
  );

  // Get broadcast status + sent, opened, clicked counts
  app.get<{ Params: { id: string } }>(
    "/v1/broadcasts/:id",
    { preHandler: requireApiKey },
    async (request, reply) => {
      const [broadcast] = await db
        .select()
        .from(broadcasts)
        .where(and(eq(broadcasts.id, request.params.id), eq(broadcasts.accountId, request.accountId)))
        .limit(1);

      if (!broadcast) {
        return reply.code(404).send({ error: "Broadcast not found" });
      }

      const [sentRow] = await db
        .select({ value: count() })
        .from(emails)
        .where(and(eq(emails.broadcastId, broadcast.id), eq(emails.status, "sent")));

      const [openedRow] = await db
        .select({ value: count() })
        .from(emailEvents)
        .innerJoin(emails, eq(emailEvents.emailId, emails.id))
        .where(and(eq(emails.broadcastId, broadcast.id), eq(emailEvents.type, "opened")));

      const [clickedRow] = await db
        .select({ value: count() })
        .from(emailEvents)
        .innerJoin(emails, eq(emailEvents.emailId, emails.id))
        .where(and(eq(emails.broadcastId, broadcast.id), eq(emailEvents.type, "clicked")));

      return reply.send({
        ...broadcast,
        stats: {
          sent: sentRow?.value ?? 0,
          opened: openedRow?.value ?? 0,
          clicked: clickedRow?.value ?? 0,
        },
      });
    }
  );
}
