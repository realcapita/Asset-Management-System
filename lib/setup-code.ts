import { createHash, timingSafeEqual } from "node:crypto";

/**
 * One-time setup code for first-run setup.
 *
 * The server operator puts SETUP_CODE in the server's .env before the first
 * start. The first administrator can only be created by someone who types that
 * code on the setup screen. In production (NODE_ENV=production) setup stays
 * locked until a code is configured, so a fresh VPS cannot be claimed by the
 * first visitor. In development and tests the code is optional unless set.
 *
 * The code itself is never logged or returned.
 */
export const SETUP_CODE_MIN_LENGTH = 12;

export type SetupCodeResult = "ok" | "not_configured" | "wrong";

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function checkSetupCode(
  submitted: unknown,
  env: Record<string, string | undefined> = process.env,
): SetupCodeResult {
  const configured = (env.SETUP_CODE ?? "").trim();
  if (configured.length < SETUP_CODE_MIN_LENGTH) {
    // A missing or too-short code is "not configured". Production refuses;
    // development keeps the old behavior so local work and tests still run.
    return env.NODE_ENV === "production" ? "not_configured" : configured.length === 0 ? "ok" : "not_configured";
  }
  const given = typeof submitted === "string" ? submitted.trim() : "";
  if (given.length === 0 || given.length > 256) return "wrong";
  return timingSafeEqual(digest(given), digest(configured)) ? "ok" : "wrong";
}
