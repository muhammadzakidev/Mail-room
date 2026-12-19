import { Queue } from "bullmq";
import { redis } from "../lib/redis";

export interface ImportJobData {
  importId: string;
}

export const importsQueue = new Queue<ImportJobData>("imports", {
  connection: redis,
  defaultJobOptions: {
    attempts: 2,
    removeOnComplete: 500,
    removeOnFail: 500,
  },
});
