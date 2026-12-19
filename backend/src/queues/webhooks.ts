import { Queue } from "bullmq";
import { redis } from "../lib/redis";

export interface WebhookJobData {
  deliveryId: string;
}

export const webhooksQueue = new Queue<WebhookJobData>("webhooks", {
  connection: redis,
  defaultJobOptions: {
    attempts: 8,
    backoff: {
      type: "exponential",
      delay: 10_000, // 10s, 20s, 40s, ... up to ~20m
    },
    removeOnComplete: 1000,
    removeOnFail: 2000,
  },
});
