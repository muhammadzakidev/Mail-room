import { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { contacts, suppressions } from "../db/schema";
import { verifyToken } from "../lib/tokens";
import { eventsQueue } from "../queues/events";

// 1x1 transparent GIF (43 bytes)
const TRANSPARENT_GIF = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64"
);

export async function trackingRoutes(app: FastifyInstance) {
  // Open tracking pixel
  app.get<{ Params: { token: string } }>("/t/o/:token.gif", async (request, reply) => {
    const payload = verifyToken<{ emailId: string }>(request.params.token);
    if (payload?.emailId) {
      await eventsQueue.add("email-opened", {
        emailId: payload.emailId,
        type: "opened",
        metadata: { userAgent: request.headers["user-agent"] ?? "" },
      });
    }

    reply
      .header("Content-Type", "image/gif")
      .header("Cache-Control", "no-store, no-cache, must-revalidate")
      .send(TRANSPARENT_GIF);
  });

  // Click tracking redirect
  app.get<{ Params: { token: string } }>("/t/c/:token", async (request, reply) => {
    const payload = verifyToken<{ emailId: string; url: string }>(request.params.token);
    if (!payload?.emailId || !payload?.url) {
      return reply.code(400).send({ error: "Invalid tracking token" });
    }

    await eventsQueue.add("email-clicked", {
      emailId: payload.emailId,
      type: "clicked",
      metadata: { url: payload.url },
    });

    return reply.redirect(payload.url, 302);
  });

  // Unsubscribe handler (shared by GET and POST)
  async function handleUnsubscribe(token: string) {
    const payload = verifyToken<{
      emailId: string;
      contactId: string;
      accountId: string;
      email: string;
    }>(token);

    if (!payload?.contactId || !payload?.accountId || !payload?.email) {
      return null;
    }

    // Mark contact unsubscribed
    await db
      .update(contacts)
      .set({ status: "unsubscribed" })
      .where(eq(contacts.id, payload.contactId));

    // Add to account suppression list
    await db
      .insert(suppressions)
      .values({
        accountId: payload.accountId,
        email: payload.email.toLowerCase(),
        reason: "unsubscribe",
      })
      .onConflictDoNothing();

    // Record unsubscribed event
    if (payload.emailId) {
      await eventsQueue.add("email-unsubscribed", {
        emailId: payload.emailId,
        type: "unsubscribed",
        metadata: { email: payload.email },
      });
    }

    return payload;
  }

  app.get<{ Params: { token: string } }>("/u/:token", async (request, reply) => {
    const payload = await handleUnsubscribe(request.params.token);
    if (!payload) {
      return reply.code(400).type("text/html").send("<h1>Invalid unsubscribe link</h1>");
    }

    return reply
      .type("text/html")
      .send(`<h1>Unsubscribed</h1><p>${payload.email} has been unsubscribed.</p>`);
  });

  app.post<{ Params: { token: string } }>("/u/:token", async (request, reply) => {
    const payload = await handleUnsubscribe(request.params.token);
    if (!payload) {
      return reply.code(400).send({ error: "Invalid unsubscribe token" });
    }

    return reply.send({ unsubscribed: true, email: payload.email });
  });
}
