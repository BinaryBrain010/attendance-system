/**
 * Changing your own password needs the current one. New clients send it with the change; older ones
 * (web, Quick Mark) call /user/checkPassword first and then send only the new password, so a correct
 * check is remembered for that session for a few minutes and used once. Kept in memory: after a
 * restart the person types the current password again.
 */
import { createHash } from "crypto";
import { Request } from "express";
import rateLimit from "express-rate-limit";
import AuthHelper from "../../../../Auth/helper/auth.helper";

const VALID_MS = 15 * 60 * 1000;
const checks = new Map<string, number>(); // hash of the session token -> valid until

const sessionKey = (req: Request) => createHash("sha256").update(req.headers.authorization || "").digest("hex");

export function rememberPasswordCheck(req: Request): void {
  const now = Date.now();
  for (const [k, until] of checks) if (until <= now) checks.delete(k);
  checks.set(sessionKey(req), now + VALID_MS);
}

export function takePasswordCheck(req: Request): boolean {
  const key = sessionKey(req);
  const until = checks.get(key) || 0;
  checks.delete(key);
  return until > Date.now();
}

/** 10 wrong current passwords per user in 15 minutes, both routes together. Correct ones do not count. */
export const passwordCheckLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  keyGenerator: (req) => `password:${AuthHelper.getUserIdFromHeader(req) || req.ip}`,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => !res.locals.wrongPassword,
  message: { success: false, message: "Too many wrong passwords. Try again in 15 minutes.", statusCode: 429 },
  standardHeaders: true,
  legacyHeaders: false,
});
