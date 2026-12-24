/**
 * Partner API key + webhook-signature crypto. API keys are shown to the partner ONCE on creation;
 * only their SHA-256 hash is stored. Webhook payloads are signed HMAC-SHA256 with the partner secret.
 */
import crypto from "crypto";

export interface GeneratedKey {
  full: string; // shown once to the partner, never stored
  keyPrefix: string; // public prefix, stored + shown in the UI to identify a key
  lastFour: string;
  keyHash: string; // sha256(full) hex — the only stored form of the secret
}

export function generateApiKey(): GeneratedKey {
  const raw = crypto.randomBytes(24).toString("base64url"); // ~32 url-safe chars
  const full = `pk_${raw}`;
  return { full, keyPrefix: full.slice(0, 12), lastFour: full.slice(-4), keyHash: hashApiKey(full) };
}

export function hashApiKey(full: string): string {
  return crypto.createHash("sha256").update(full.trim()).digest("hex");
}

export function generateWebhookSecret(): string {
  return `whsec_${crypto.randomBytes(24).toString("base64url")}`;
}

/** HMAC-SHA256 of the raw request body, hex. Sent in the X-Webhook-Signature header. */
export function signWebhook(secret: string, rawBody: string): string {
  return crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
}

/** Constant-time compare for an incoming key hash against a stored one. */
export function safeEqualHex(a: string, b: string): boolean {
  try {
    const ba = Buffer.from(a, "hex"); const bb = Buffer.from(b, "hex");
    return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
  } catch { return false; }
}
