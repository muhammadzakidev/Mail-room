import { FastifyRequest, FastifyReply } from "fastify";
import { and, eq, isNull } from "drizzle-orm";
import { db } from "../db";
import { apiKeys } from "../db/schema";
import { extractKeyPrefix, verifyApiKeyHash } from "../lib/api-keys";

declare module "fastify" {
  interface FastifyRequest {
    accountId: string;
    apiKeyId: string;
  }
}

export async function requireApiKey(request: FastifyRequest, reply: FastifyReply) {
  const authHeader = request.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return reply.code(401).send({ error: "Missing or invalid Authorization header" });
  }

  const rawKey = authHeader.slice("Bearer ".length).trim();
  const prefix = extractKeyPrefix(rawKey);
  if (!prefix) {
    return reply.code(401).send({ error: "Invalid API key format" });
  }

  const [keyRow] = await db
    .select()
    .from(apiKeys)
    .where(and(eq(apiKeys.prefix, prefix), isNull(apiKeys.revokedAt)))
    .limit(1);

  if (!keyRow || !verifyApiKeyHash(rawKey, keyRow.keyHash)) {
    return reply.code(401).send({ error: "Invalid or revoked API key" });
  }

  // Update last_used_at in background (don't block the request)
  db.update(apiKeys)
    .set({ lastUsedAt: new Date() })
    .where(eq(apiKeys.id, keyRow.id))
    .catch(() => {});

  request.accountId = keyRow.accountId;
  request.apiKeyId = keyRow.id;
}
