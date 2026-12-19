import crypto from "crypto";
import fs from "fs";
import path from "path";
import { pipeline } from "stream/promises";
import { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { config } from "../config";
import { db } from "../db";
import { audiences, contacts, imports } from "../db/schema";
import { requireApiKey } from "../middleware/auth";
import { importsQueue } from "../queues/imports";

const createAudienceSchema = z.object({
  name: z.string().min(1).max(100),
});

const createContactSchema = z.object({
  email: z.string().email(),
  firstName: z.string().max(100).optional(),
  status: z.enum(["subscribed", "unsubscribed"]).optional(),
});

export async function audienceRoutes(app: FastifyInstance) {
  // Create an audience
  app.post("/v1/audiences", { preHandler: requireApiKey }, async (request, reply) => {
    const parsed = createAudienceSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    const [audience] = await db
      .insert(audiences)
      .values({
        accountId: request.accountId,
        name: parsed.data.name,
      })
      .returning();

    return reply.code(201).send(audience);
  });

  // List audiences
  app.get("/v1/audiences", { preHandler: requireApiKey }, async (request, reply) => {
    const rows = await db
      .select()
      .from(audiences)
      .where(eq(audiences.accountId, request.accountId));

    return reply.send({ data: rows });
  });

  // Add a single contact to an audience
  app.post<{ Params: { id: string } }>(
    "/v1/audiences/:id/contacts",
    { preHandler: requireApiKey },
    async (request, reply) => {
      const parsed = createContactSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.code(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
      }

      const [audience] = await db
        .select({ id: audiences.id })
        .from(audiences)
        .where(and(eq(audiences.id, request.params.id), eq(audiences.accountId, request.accountId)))
        .limit(1);

      if (!audience) {
        return reply.code(404).send({ error: "Audience not found" });
      }

      const [contact] = await db
        .insert(contacts)
        .values({
          audienceId: audience.id,
          email: parsed.data.email.toLowerCase(),
          firstName: parsed.data.firstName ?? null,
          status: parsed.data.status ?? "subscribed",
        })
        .onConflictDoUpdate({
          target: [contacts.audienceId, contacts.email],
          set: {
            firstName: parsed.data.firstName ?? null,
            status: parsed.data.status ?? "subscribed",
          },
        })
        .returning();

      return reply.code(201).send(contact);
    }
  );

  // List contacts in an audience
  app.get<{ Params: { id: string }; Querystring: { limit?: string; offset?: string } }>(
    "/v1/audiences/:id/contacts",
    { preHandler: requireApiKey },
    async (request, reply) => {
      const [audience] = await db
        .select({ id: audiences.id })
        .from(audiences)
        .where(and(eq(audiences.id, request.params.id), eq(audiences.accountId, request.accountId)))
        .limit(1);

      if (!audience) {
        return reply.code(404).send({ error: "Audience not found" });
      }

      const limit = Math.min(Number(request.query.limit) || 50, 500);
      const offset = Number(request.query.offset) || 0;

      const rows = await db
        .select()
        .from(contacts)
        .where(eq(contacts.audienceId, audience.id))
        .limit(limit)
        .offset(offset);

      return reply.send({ data: rows });
    }
  );

  // Upload a CSV file and enqueue a background import job (202 Accepted)
  app.post<{ Params: { id: string } }>(
    "/v1/audiences/:id/imports",
    { preHandler: requireApiKey },
    async (request, reply) => {
      const [audience] = await db
        .select({ id: audiences.id })
        .from(audiences)
        .where(and(eq(audiences.id, request.params.id), eq(audiences.accountId, request.accountId)))
        .limit(1);

      if (!audience) {
        return reply.code(404).send({ error: "Audience not found" });
      }

      const file = await request.file();
      if (!file) {
        return reply.code(400).send({ error: "CSV file is required" });
      }

      fs.mkdirSync(config.UPLOAD_DIR, { recursive: true });
      const importId = crypto.randomUUID();
      const filePath = path.join(config.UPLOAD_DIR, `${importId}.csv`);

      // Stream uploaded CSV directly to shared volume
      await pipeline(file.file, fs.createWriteStream(filePath));

      // Commit import row first, then enqueue
      await db.insert(imports).values({
        id: importId,
        audienceId: audience.id,
        status: "queued",
        filePath,
      });

      await importsQueue.add(
        "import-csv",
        { importId },
        { jobId: `import-${importId}` }
      );

      return reply.code(202).send({ importId });
    }
  );

  // Poll import progress and invalid rows count
  app.get<{ Params: { id: string } }>(
    "/v1/imports/:id",
    { preHandler: requireApiKey },
    async (request, reply) => {
      const [row] = await db
        .select({
          id: imports.id,
          audienceId: imports.audienceId,
          status: imports.status,
          progress: imports.progress,
          totalRows: imports.totalRows,
          invalidRows: imports.invalidRows,
          reportPath: imports.reportPath,
          createdAt: imports.createdAt,
        })
        .from(imports)
        .innerJoin(audiences, eq(imports.audienceId, audiences.id))
        .where(and(eq(imports.id, request.params.id), eq(audiences.accountId, request.accountId)))
        .limit(1);

      if (!row) {
        return reply.code(404).send({ error: "Import not found" });
      }

      return reply.send(row);
    }
  );

  // Download invalid rows report CSV
  app.get<{ Params: { id: string } }>(
    "/v1/imports/:id/report",
    { preHandler: requireApiKey },
    async (request, reply) => {
      const [row] = await db
        .select({ reportPath: imports.reportPath })
        .from(imports)
        .innerJoin(audiences, eq(imports.audienceId, audiences.id))
        .where(and(eq(imports.id, request.params.id), eq(audiences.accountId, request.accountId)))
        .limit(1);

      if (!row || !row.reportPath || !fs.existsSync(row.reportPath)) {
        return reply.code(404).send({ error: "Report not found" });
      }

      reply.header("Content-Type", "text/csv");
      return reply.send(fs.createReadStream(row.reportPath));
    }
  );
}
