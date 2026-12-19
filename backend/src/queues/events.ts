import { Queue } from "bullmq";
import { redis } from "../lib/redis";

export interface EventJobData {
  emailId: string;
  type: "opened" | "clicked" | "unsubscribed";
  metadata?: Record<string, unknown>;
}

export const eventsQueue = new Queue<EventJobData>("events", {
  connection: redis,
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: "exponential",
      delay: 2000,
    },
    removeOnComplete: 1000,
    removeOnFail: 1000,
  },
});
