import { FastifyInstance } from "fastify";
import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { emails, emailEvents, suppressions } from "../db/schema";
import { checkDailyQuota } from "../lib/quota";
import { requireApiKey } from "../middleware/auth";
import { sendQueue, sendJobId } from "../queues/send";

const sendEmailSchema = z
  .object({
    from: z.string().email(),
    to: z.string().email(),
    subject: z.string().optional(),
    html: z.string().optional(),
    text: z.string().optional(),
    templateId: z.string().uuid().optional(),
    variables: z.record(z.unknown()).optional(),
    scheduled_at: z.string().datetime().optional(),
  })
  .refine((data) => Boolean(data.templateId || data.html || data.text), {
    message: "Provide either templateId, html, or text",
  })
  .refine((data) => Boolean(data.templateId || data.subject), {
    message: "Provide subject when not using a template",
  });

const batchSchema = z.array(sendEmailSchema).min(1).max(100);

export async function emailRoutes(app: FastifyInstance) {
  // Send a single email (202 Accepted)
  app.post("/v1/emails", { preHandler: requireApiKey }, async (request, reply) => {
    const parsed = sendEmailSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    const idempotencyKey = request.headers["idempotency-key"];
    const key =
      typeof idempotencyKey === "string" && idempotencyKey.trim() !== ""
        ? idempotencyKey.trim()
        : null;

    // 1. Check idempotency key first (retries don't consume quota)
    if (key) {
      const [existing] = await db
        .select({ id: emails.id })
        .from(emails)
        .where(and(eq(emails.accountId, request.accountId), eq(emails.idempotencyKey, key)))
        .limit(1);

      if (existing) {
        return reply.code(202).send({ id: existing.id });
      }
    }

    // 2. Check suppression list
    const recipient = parsed.data.to.toLowerCase();
    const [suppressed] = await db
      .select({ reason: suppressions.reason })
      .from(suppressions)
      .where(and(eq(suppressions.accountId, request.accountId), eq(suppressions.email, recipient)))
      .limit(1);

    if (suppressed) {
      return reply.code(422).send({
        error: `Recipient is suppressed (${suppressed.reason})`,
      });
    }

    // 3. Check daily quota
    const allowed = await checkDailyQuota(request.accountId, 1);
    if (!allowed) {
      return reply.code(429).send({ error: "Daily email quota exceeded" });
    }

    // 4. Calculate optional delay for scheduled_at
    const scheduledAt = parsed.data.scheduled_at ? new Date(parsed.data.scheduled_at) : null;
    const delay = scheduledAt ? Math.max(0, scheduledAt.getTime() - Date.now()) : 0;

    // 5. Save row in Postgres first (commit before enqueue)
    let createdId: string;
    try {
      const [created] = await db
        .insert(emails)
        .values({
          accountId: request.accountId,
          templateId: parsed.data.templateId ?? null,
          from: parsed.data.from,
          to: recipient,
          subject: parsed.data.subject ?? "",
          html: parsed.data.html ?? null,
          text: parsed.data.text ?? null,
          variables: parsed.data.variables ?? null,
          status: "queued",
          idempotencyKey: key,
          scheduledAt,
        })
        .returning({ id: emails.id });

      createdId = created.id;
    } catch (err: unknown) {
      const pgErr = err as { code?: string };
      if (key && pgErr.code === "23505") {
        const [existing] = await db
          .select({ id: emails.id })
          .from(emails)
          .where(and(eq(emails.accountId, request.accountId), eq(emails.idempotencyKey, key)))
          .limit(1);

        if (existing) {
          return reply.code(202).send({ id: existing.id });
        }
      }
      throw err;
    }

    // 6. Enqueue job (delayed if scheduled_at is in the future)
    await sendQueue.add(
      "send-email",
      { emailId: createdId },
      {
        jobId: sendJobId(createdId),
        ...(delay > 0 ? { delay } : {}),
      }
    );

    return reply.code(202).send({ id: createdId });
  });

  // Send up to 100 emails in one request
  app.post("/v1/emails/batch", { preHandler: requireApiKey }, async (request, reply) => {
    const parsed = batchSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid batch body", details: parsed.error.flatten() });
    }

    // Filter out suppressed recipients
    const recipients = parsed.data.map((item) => item.to.toLowerCase());
    const suppressedRows = await db
      .select({ email: suppressions.email })
      .from(suppressions)
      .where(
        and(eq(suppressions.accountId, request.accountId), inArray(suppressions.email, recipients))
      );

    if (suppressedRows.length > 0) {
      return reply.code(422).send({
        error: "One or more recipients are suppressed",
        suppressed: suppressedRows.map((r) => r.email),
      });
    }

    const allowed = await checkDailyQuota(request.accountId, parsed.data.length);
    if (!allowed) {
      return reply.code(429).send({ error: "Daily email quota exceeded" });
    }

    const inserted = await db
      .insert(emails)
      .values(
        parsed.data.map((item) => ({
          accountId: request.accountId,
          templateId: item.templateId ?? null,
          from: item.from,
          to: item.to.toLowerCase(),
          subject: item.subject ?? "",
          html: item.html ?? null,
          text: item.text ?? null,
          variables: item.variables ?? null,
          status: "queued",
          scheduledAt: item.scheduled_at ? new Date(item.scheduled_at) : null,
        }))
      )
      .returning({ id: emails.id, scheduledAt: emails.scheduledAt });

    await sendQueue.addBulk(
      inserted.map((row) => {
        const delay = row.scheduledAt ? Math.max(0, row.scheduledAt.getTime() - Date.now()) : 0;
        return {
          name: "send-email",
          data: { emailId: row.id },
          opts: {
            jobId: sendJobId(row.id),
            ...(delay > 0 ? { delay } : {}),
          },
        };
      })
    );

    return reply.code(202).send(inserted.map((row) => ({ id: row.id })));
  });

  // List recent emails for the dashboard
  app.get("/v1/emails", { preHandler: requireApiKey }, async (request, reply) => {
    const rows = await db
      .select({
        id: emails.id,
        from: emails.from,
        to: emails.to,
        subject: emails.subject,
        status: emails.status,
        scheduledAt: emails.scheduledAt,
        sentAt: emails.sentAt,
        error: emails.error,
        createdAt: emails.createdAt,
      })
      .from(emails)
      .where(eq(emails.accountId, request.accountId))
      .orderBy(desc(emails.createdAt))
      .limit(50);

    return reply.send({ data: rows });
  });

  // Get email status and timeline of events
  app.get<{ Params: { id: string } }>(
    "/v1/emails/:id",
    { preHandler: requireApiKey },
    async (request, reply) => {
      const [email] = await db
        .select()
        .from(emails)
        .where(and(eq(emails.id, request.params.id), eq(emails.accountId, request.accountId)))
        .limit(1);

      if (!email) {
        return reply.code(404).send({ error: "Email not found" });
      }

      const events = await db
        .select()
        .from(emailEvents)
        .where(eq(emailEvents.emailId, email.id))
        .orderBy(asc(emailEvents.createdAt));

      return reply.send({ ...email, events });
    }
  );

  // Cancel a scheduled/queued email (200, or 409 if already sent)
  app.post<{ Params: { id: string } }>(
    "/v1/emails/:id/cancel",
    { preHandler: requireApiKey },
    async (request, reply) => {
      const [email] = await db
        .select()
        .from(emails)
        .where(and(eq(emails.id, request.params.id), eq(emails.accountId, request.accountId)))
        .limit(1);

      if (!email) {
        return reply.code(404).send({ error: "Email not found" });
      }

      if (email.status === "cancelled") {
        return reply.send({ id: email.id, status: "cancelled" });
      }

      if (email.status !== "queued") {
        return reply.code(409).send({
          error: `Cannot cancel email with status '${email.status}'`,
        });
      }

      // Remove delayed/waiting job from BullMQ if still present
      const job = await sendQueue.getJob(sendJobId(email.id));
      if (job) {
        await job.remove();
      }

      await db
        .update(emails)
        .set({ status: "cancelled" })
        .where(eq(emails.id, email.id));

      return reply.send({ id: email.id, status: "cancelled" });
    }
  );
}
