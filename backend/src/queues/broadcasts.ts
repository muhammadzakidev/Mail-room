import { Queue } from "bullmq";
import { redis } from "../lib/redis";

export interface BroadcastJobData {
  broadcastId: string;
}

export const broadcastsQueue = new Queue<BroadcastJobData>("broadcasts", {
  connection: redis,
  defaultJobOptions: {
    attempts: 3,
    backoff: {
      type: "exponential",
      delay: 3000,
    },
    removeOnComplete: 500,
    removeOnFail: 500,
  },
});
