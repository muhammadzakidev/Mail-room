import { eq } from "drizzle-orm";
import { db } from "../db";
import { accounts } from "../db/schema";
import { redis } from "./redis";

const FORTY_EIGHT_HOURS = 48 * 60 * 60;

// Check and increment daily quota counter in Redis: quota:{accountId}:{YYYY-MM-DD}
export async function checkDailyQuota(accountId: string, count = 1): Promise<boolean> {
  const [account] = await db
    .select({ dailyQuota: accounts.dailyQuota })
    .from(accounts)
    .where(eq(accounts.id, accountId))
    .limit(1);

  const limit = account?.dailyQuota ?? 100;
  const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  const key = `quota:${accountId}:${today}`;

  const newTotal = await redis.incrby(key, count);
  if (newTotal === count) {
    await redis.expire(key, FORTY_EIGHT_HOURS);
  }

  if (newTotal > limit) {
    // Roll back increment so counter stays accurate
    await redis.decrby(key, count);
    return false;
  }

  return true;
}
