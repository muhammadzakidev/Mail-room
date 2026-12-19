import crypto from "crypto";

// Key format: mr_live_<8-char-public-id>_<32-char-random-secret>
export function generateApiKey() {
  const publicId = crypto.randomBytes(4).toString("hex"); // 8 hex chars
  const secret = crypto.randomBytes(16).toString("hex"); // 32 hex chars
  const prefix = `mr_live_${publicId}`;
  const fullKey = `${prefix}_${secret}`;
  const keyHash = hashApiKey(fullKey);

  return { fullKey, prefix, keyHash };
}

export function hashApiKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey).digest("hex");
}

// Extract "mr_live_<8-char>" from "mr_live_<8-char>_<32-char>"
export function extractKeyPrefix(rawKey: string): string | null {
  const parts = rawKey.split("_");
  if (parts.length !== 4 || parts[0] !== "mr") {
    return null;
  }
  return `${parts[0]}_${parts[1]}_${parts[2]}`;
}

// Constant-time comparison to prevent timing attacks
export function verifyApiKeyHash(rawKey: string, storedHash: string): boolean {
  const incomingHash = hashApiKey(rawKey);
  const a = Buffer.from(incomingHash, "hex");
  const b = Buffer.from(storedHash, "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
