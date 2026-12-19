import { FastifyInstance } from "fastify";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../db";
import { accounts, apiKeys } from "../db/schema";
import { generateApiKey } from "../lib/api-keys";
import { requireApiKey } from "../middleware/auth";

const createAccountSchema = z.object({
  name: z.string().min(1).max(100),
  dailyQuota: z.number().int().positive().optional(),
});

export async function accountRoutes(app: FastifyInstance) {
  // Create a new account and return its first API key (shown once)
  app.post("/v1/accounts", async (request, reply) => {
    const parsed = createAccountSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: "Invalid request body", details: parsed.error.flatten() });
    }

    const { name, dailyQuota } = parsed.data;
    const { fullKey, prefix, keyHash } = generateApiKey();

    const [account] = await db
      .insert(accounts)
      .values({ name, dailyQuota: dailyQuota ?? 100 })
      .returning();

    const [createdKey] = await db
      .insert(apiKeys)
      .values({
        accountId: account.id,
        prefix,
        keyHash,
      })
      .returning({
        id: apiKeys.id,
        prefix: apiKeys.prefix,
        createdAt: apiKeys.createdAt,
      });

    return reply.code(201).send({
      account,
      apiKey: {
        ...createdKey,
        key: fullKey, // Shown only once
      },
    });
  });

  // Check current authenticated account
  app.get("/v1/me", { preHandler: requireApiKey }, async (request, reply) => {
    const [account] = await db
      .select()
      .from(accounts)
      .where(eq(accounts.id, request.accountId))
      .limit(1);

    if (!account) {
      return reply.code(404).send({ error: "Account not found" });
    }

    return reply.send({ account });
  });

  // Create a new API key for the authenticated account
  app.post("/v1/api-keys", { preHandler: requireApiKey }, async (request, reply) => {
    const { fullKey, prefix, keyHash } = generateApiKey();

    const [createdKey] = await db
      .insert(apiKeys)
      .values({
        accountId: request.accountId,
        prefix,
        keyHash,
      })
      .returning({
        id: apiKeys.id,
        prefix: apiKeys.prefix,
        createdAt: apiKeys.createdAt,
      });

    return reply.code(201).send({
      ...createdKey,
      key: fullKey, // Shown only once
    });
  });

  // List API keys for the authenticated account (never returns keyHash)
  app.get("/v1/api-keys", { preHandler: requireApiKey }, async (request, reply) => {
    const keys = await db
      .select({
        id: apiKeys.id,
        prefix: apiKeys.prefix,
        lastUsedAt: apiKeys.lastUsedAt,
        revokedAt: apiKeys.revokedAt,
        createdAt: apiKeys.createdAt,
      })
      .from(apiKeys)
      .where(eq(apiKeys.accountId, request.accountId));

    return reply.send({ data: keys });
  });

  // Revoke an API key
  app.delete<{ Params: { id: string } }>(
    "/v1/api-keys/:id",
    { preHandler: requireApiKey },
    async (request, reply) => {
      const [revoked] = await db
        .update(apiKeys)
        .set({ revokedAt: new Date() })
        .where(and(eq(apiKeys.id, request.params.id), eq(apiKeys.accountId, request.accountId)))
        .returning({ id: apiKeys.id, revokedAt: apiKeys.revokedAt });

      if (!revoked) {
        return reply.code(404).send({ error: "API key not found" });
      }

      return reply.send(revoked);
    }
  );
}
