import crypto from "crypto";
import Fastify from "fastify";

// Tiny Fastify app that verifies Mailroom webhook signatures and logs events.
// Set FAIL=true to return 500 for the webhook-down failure drill.
const app = Fastify({ logger: true });

// Keep raw body string for HMAC verification
app.addContentTypeParser("application/json", { parseAs: "string" }, (_req, body, done) => {
  done(null, body);
});

const receivedEvents: Array<{
  receivedAt: string;
  signature: string;
  verified: boolean | null;
  body: unknown;
}> = [];

async function handleWebhook(request: { headers: Record<string, unknown>; body: unknown }, reply: { code: (n: number) => { send: (v: unknown) => unknown } }) {
  if (process.env.FAIL === "true") {
    app.log.warn("FAIL=true is set, returning 500");
    return reply.code(500).send({ error: "Simulated webhook failure (FAIL=true)" });
  }

  const rawBody = typeof request.body === "string" ? request.body : JSON.stringify(request.body);
  const signature = String(request.headers["x-mailroom-signature"] || "");
  const secret = process.env.WEBHOOK_SECRET;

  let verified: boolean | null = null;
  if (secret) {
    const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    verified = a.length === b.length && crypto.timingSafeEqual(a, b);
    if (!verified) {
      app.log.warn("Invalid webhook signature");
      return reply.code(401).send({ error: "Invalid signature" });
    }
  }

  const parsed = JSON.parse(rawBody);
  app.log.info({ type: parsed.type, verified }, "Webhook event received");

  receivedEvents.unshift({
    receivedAt: new Date().toISOString(),
    signature,
    verified,
    body: parsed,
  });
  if (receivedEvents.length > 100) receivedEvents.pop();

  return reply.code(200).send({ ok: true, verified });
}

app.post("/", handleWebhook);
app.post("/webhook", handleWebhook);

app.get("/events", async () => ({ count: receivedEvents.length, data: receivedEvents }));
app.get("/health", async () => ({ ok: true, failMode: process.env.FAIL === "true" }));

const port = Number(process.env.PORT) || 4000;
app.listen({ port, host: "0.0.0.0" }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
