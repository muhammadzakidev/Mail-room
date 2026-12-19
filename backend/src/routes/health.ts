import { FastifyInstance } from "fastify";
import { pool } from "../db";
import { redis } from "../lib/redis";

export async function healthRoutes(app: FastifyInstance) {
  app.get("/health", async (_request, reply) => {
    let postgresStatus = "ok";
    let redisStatus = "ok";

    try {
      await pool.query("SELECT 1");
    } catch {
      postgresStatus = "error";
    }

    try {
      const pong = await redis.ping();
      if (pong !== "PONG") redisStatus = "error";
    } catch {
      redisStatus = "error";
    }

    const healthy = postgresStatus === "ok" && redisStatus === "ok";
    return reply.code(healthy ? 200 : 503).send({
      api: "ok",
      postgres: postgresStatus,
      redis: redisStatus,
    });
  });
}
