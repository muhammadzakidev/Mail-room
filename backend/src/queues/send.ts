import { Queue } from "bullmq";
import { redis } from "../lib/redis";

export interface SendJobData {
  emailId: string;
}

export const sendQueue = new Queue<SendJobData>("send", {
  connection: redis,
  defaultJobOptions: {
    attempts: 5,
    backoff: {
      type: "exponential",
      delay: 2000,
    },
    removeOnComplete: 1000,
    removeOnFail: 5000,
  },
});

export function sendJobId(emailId: string): string {
  return `send-${emailId}`;
}
