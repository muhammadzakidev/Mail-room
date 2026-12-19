import Redis from "ioredis";
import { config } from "../config";

// maxRetriesPerRequest: null is required by BullMQ
export const redis = new Redis(config.REDIS_URL, {
  maxRetriesPerRequest: null,
});
