import { Queue } from "bullmq";
import { redis } from "../lib/redis";

export interface MaintenanceJobData {
  task: "nightly-cleanup";
}

export const maintenanceQueue = new Queue<MaintenanceJobData>("maintenance", {
  connection: redis,
  defaultJobOptions: {
    attempts: 1,
    removeOnComplete: 50,
    removeOnFail: 50,
  },
});
