import { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { templates } from "../db/schema";
import { requireApiKey } from "../middleware/auth";

const createTemplateSchema = z.object({
  name: z.string().min(1).max(100),
  subject: z.string().min(1),
  html: z.string().min(1),
});

const updateTemplateSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  subject: z.string().min(1).optional(),
  html: z.string().min(1).optional(),
});

export async function templateRoutes(app: FastifyInstance) {
  // Create a template
  app.post("/v1/templates", { preHandler: requireApiKey }, async (request, reply) => {
    const parsed = createTemplateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    const [template] = await db
      .insert(templates)
      .values({
        accountId: request.accountId,
        name: parsed.data.name,
        subject: parsed.data.subject,
        html: parsed.data.html,
      })
      .returning();

    return reply.code(201).send(template);
  });

  // List templates
  app.get("/v1/templates", { preHandler: requireApiKey }, async (request, reply) => {
    const rows = await db
      .select()
      .from(templates)
      .where(eq(templates.accountId, request.accountId));

    return reply.send({ data: rows });
  });

  // Get one template
  app.get<{ Params: { id: string } }>(
    "/v1/templates/:id",
    { preHandler: requireApiKey },
    async (request, reply) => {
      const [template] = await db
        .select()
        .from(templates)
        .where(and(eq(templates.id, request.params.id), eq(templates.accountId, request.accountId)))
        .limit(1);

      if (!template) {
        return reply.code(404).send({ error: "Template not found" });
      }

      return reply.send(template);
    }
  );

  // Update a template
  app.patch<{ Params: { id: string } }>(
    "/v1/templates/:id",
    { preHandler: requireApiKey },
    async (request, reply) => {
      const parsed = updateTemplateSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
      }

      const [updated] = await db
        .update(templates)
        .set(parsed.data)
        .where(and(eq(templates.id, request.params.id), eq(templates.accountId, request.accountId)))
        .returning();

      if (!updated) {
        return reply.code(404).send({ error: "Template not found" });
      }

      return reply.send(updated);
    }
  );
}
