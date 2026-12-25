import crypto from "node:crypto";

/**
 * Password hashing and verification.
 *
 * Stored format: `salt:hash`, both hex — 32 hex chars (16-byte scrypt salt)
 * followed by 128 hex chars (64-byte scrypt digest), 161 characters total.
 *
 * The strict format gate below is a security control, not a nicety:
 * `crypto.timingSafeEqual` returns true for two EMPTY buffers, so a stored
 * value like "salt:zz" (non-hex digest → empty Buffer) historically verified
 * as TRUE against any password. Every verify now rejects a stored hash that
 * does not match HASH_RE before any derivation happens.
 */

export const HASH_RE = /^[0-9a-f]{32}:[0-9a-f]{128}$/i;

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

const SALT_BYTES = 16;
const KEY_BYTES = 64;

export type PasswordError = "too_short" | "too_long" | "not_string";

/**
 * Shared password-creation policy.
 * Returns null when valid, otherwise a machine-readable reason.
 * Used by setup and password changes — never by login (login accepts
 * whatever stored hash exists, including legacy short passwords).
 */
export function checkPasswordPolicy(password: unknown): PasswordError | null {
  if (typeof password !== "string") return "not_string";
  if (password.length < PASSWORD_MIN) return "too_short";
  if (password.length > PASSWORD_MAX) return "too_long";
  return null;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(SALT_BYTES);
  const hash = crypto.scryptSync(password, salt, KEY_BYTES);
  return `${salt.toString("hex")}:${hash.toString("hex")}`;
}

/**
 * Verify a password against a stored hash.
 * Malformed or non-string stored hashes ALWAYS return false — they can never
 * authenticate, no matter the password.
 */
export function verifyPassword(password: string, stored: string): boolean {
  if (typeof password !== "string" || typeof stored !== "string") return false;
  if (!HASH_RE.test(stored)) return false;
  const sep = stored.indexOf(":");
  const saltHex = stored.slice(0, sep);
  const hashHex = stored.slice(sep + 1);
  const expected = Buffer.from(hashHex, "hex");
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

/**
 * Verify against an unknown stored value while keeping the constant-ish
 * shape of the work: malformed hashes fail here, at the gate, before any
 * buffer parsing. Kept as a separate export so call sites that fetch the
 * hash row can pass it straight through.
 */
export function isCredentialFormat(hash: unknown): hash is string {
  return typeof hash === "string" && HASH_RE.test(hash);
}
