import Fastify from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import { createBullBoard } from "@bull-board/api";
import { BullMQAdapter } from "@bull-board/api/bullMQAdapter";
import { FastifyAdapter } from "@bull-board/fastify";
import { config } from "./config";
import { pool } from "./db";
import { redis } from "./lib/redis";
import { sendQueue } from "./queues/send";
import { importsQueue } from "./queues/imports";
import { broadcastsQueue } from "./queues/broadcasts";
import { eventsQueue } from "./queues/events";
import { webhooksQueue } from "./queues/webhooks";
import { maintenanceQueue } from "./queues/maintenance";
import { healthRoutes } from "./routes/health";
import { accountRoutes } from "./routes/accounts";
import { templateRoutes } from "./routes/templates";
import { emailRoutes } from "./routes/emails";
import { audienceRoutes } from "./routes/audiences";
import { broadcastRoutes } from "./routes/broadcasts";
import { trackingRoutes } from "./routes/tracking";
import { webhookRoutes } from "./routes/webhooks";

const app = Fastify({
  logger: {
    level: "info",
  },
  routerOptions: {
    maxParamLength: 2048,
  },
});

// Allow dashboard on port 3001 to call the API
app.register(cors, {
  origin: true,
});

// Redis-backed rate limit: 100 requests per minute per API key
app.register(rateLimit, {
  max: 100,
  timeWindow: "1 minute",
  redis,
  keyGenerator: (request) => {
    const auth = request.headers.authorization;
    if (auth && auth.startsWith("Bearer ")) {
      return `rl:${auth.slice(7, 25)}`;
    }
    return `rl:${request.ip}`;
  },
});

// Support multipart CSV uploads (up to 20 MB)
app.register(multipart, {
  limits: {
    fileSize: 20 * 1024 * 1024,
  },
});

// Bull Board queue dashboard at /admin/queues protected by Basic Auth
const serverAdapter = new FastifyAdapter();
serverAdapter.setBasePath("/admin/queues");
createBullBoard({
  queues: [
    new BullMQAdapter(sendQueue),
    new BullMQAdapter(importsQueue),
    new BullMQAdapter(broadcastsQueue),
    new BullMQAdapter(eventsQueue),
    new BullMQAdapter(webhooksQueue),
    new BullMQAdapter(maintenanceQueue),
  ],
  serverAdapter,
});

app.register(async (adminApp) => {
  adminApp.addHook("preHandler", async (request, reply) => {
    const auth = request.headers.authorization;
    const expected =
      "Basic " + Buffer.from(`${config.ADMIN_USER}:${config.ADMIN_PASSWORD}`).toString("base64");
    if (auth !== expected) {
      reply.header("WWW-Authenticate", 'Basic realm="Mailroom Admin"');
      return reply.code(401).send({ error: "Unauthorized" });
    }
  });
  adminApp.register(serverAdapter.registerPlugin(), { prefix: "/admin/queues" });
});

app.register(healthRoutes);
app.register(accountRoutes);
app.register(templateRoutes);
app.register(emailRoutes);
app.register(audienceRoutes);
app.register(broadcastRoutes);
app.register(trackingRoutes);
app.register(webhookRoutes);

async function start() {
  try {
    await app.listen({ port: config.PORT, host: "0.0.0.0" });
    app.log.info(`Mailroom API running on port ${config.PORT}`);
  } catch (err) {
    app.log.error(err);
    process.exit(1);
  }
}

async function shutdown(signal: string) {
  app.log.info(`Received ${signal}, shutting down API...`);
  await app.close();
  await Promise.all([
    sendQueue.close(),
    importsQueue.close(),
    broadcastsQueue.close(),
    eventsQueue.close(),
    webhooksQueue.close(),
    maintenanceQueue.close(),
  ]);
  await redis.quit();
  await pool.end();
  process.exit(0);
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));

start();
