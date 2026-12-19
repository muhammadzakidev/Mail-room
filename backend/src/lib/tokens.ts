import crypto from "crypto";
import { config } from "../config";

// Sign a small JSON object into "<base64url>.<hmac>"
export function signToken(payload: Record<string, string>): string {
  const data = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto
    .createHmac("sha256", config.SIGNING_SECRET)
    .update(data)
    .digest("base64url");
  return `${data}.${sig}`;
}

// Verify HMAC signature and return the parsed object (or null if forged)
export function verifyToken<T = Record<string, string>>(token: string): T | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;

  const [data, sig] = parts;
  const expectedSig = crypto
    .createHmac("sha256", config.SIGNING_SECRET)
    .update(data)
    .digest("base64url");

  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    return JSON.parse(Buffer.from(data, "base64url").toString("utf8")) as T;
  } catch {
    return null;
  }
}
