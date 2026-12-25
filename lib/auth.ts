import crypto from "node:crypto";
import { cookies } from "next/headers";
import { readUsers as readUsersRuntime } from "./db-runtime";
import { checkPasswordPolicy, hashPassword, isCredentialFormat, verifyPassword } from "./password";
import { assertPostgresRuntimeConfig } from "./db-mode.ts";
import { accountMatchesIdentifier, loginKey } from "./account-identity.ts";

async function pg() {
  assertPostgresRuntimeConfig();
  const mod = await import("./db-pg.ts");
  await mod.initializeSchema();
  return mod;
}

const COOKIE = "pids_session";
const SESSION_DAYS = 7;
const LOGIN_MAX_FAILS = 5;
const LOGIN_LOCK_MS = 10 * 60 * 1000;
const LOGIN_ENTRY_TTL_MS = 30 * 60 * 1000;

export {
  hashPassword,
  verifyPassword,
  checkPasswordPolicy,
  isCredentialFormat,
} from "./password";
export type { PasswordError } from "./password";

export function postgresConfigured(): boolean {
  assertPostgresRuntimeConfig();
  return true;
}

export type CredentialState = {
  passwordHash: string;
  mustChange: boolean;
  isTemporary: boolean;
};

export type PasswordChangeResult = { ok: true } | { ok: false; status: number; error: string };

function loginLimitKey(identifier: string): string {
  // Never store a raw identifier in a rate-limit table: usernames and emails
  // are personal data, and logs/metrics must not be able to leak them.
  return crypto.createHash("sha256").update(loginKey(identifier)).digest("hex");
}

export async function setPassword(
  userId: string,
  password: string,
  options: { temporary?: boolean } = {},
): Promise<void> {
  const db = await pg();
  await db.setPassword(userId, hashPassword(password), { temporary: options.temporary !== false });
}

/** Reads a user's credential policy without ever returning it to a client. */
export async function readCredentialState(userId: string): Promise<CredentialState | null> {
  const db = await pg();
  const row = await db.getCredentialState(userId);
  if (!row) return null;
  return {
    passwordHash: row.passwordHash,
    mustChange: row.mustChange,
    isTemporary: row.isTemporary,
  };
}

/** Resolves a login identifier against the authoritative application registry. */
export async function resolveUserByIdentifier(identifier: string) {
  const key = loginKey(identifier);
  if (!key) return null;
  const users = await readUsersRuntime();
  return users.find((u) => u.active === true && accountMatchesIdentifier(u, key)) ?? null;
}

/** Persistent brute-force lockout, shared by all app instances/processes. */
export async function checkLoginLock(identifier: string): Promise<{ locked: boolean; fails: number }> {
  const key = loginLimitKey(identifier);
  const now = Date.now();
  const db = await pg();
  const row = await db.getLoginLimit(key);
  if (!row) return { locked: false, fails: 0 };
  if (row.lockedUntil > now) return { locked: true, fails: row.fails };
  if (row.seenAt < now - LOGIN_ENTRY_TTL_MS) return { locked: false, fails: 0 };
  return { locked: false, fails: row.fails };
}

export async function recordLoginFailure(identifier: string): Promise<{ locked: boolean; fails: number }> {
  const db = await pg();
  const result = await db.incrementLoginLimit(
    loginLimitKey(identifier),
    Date.now(),
    LOGIN_MAX_FAILS,
    LOGIN_LOCK_MS,
    LOGIN_ENTRY_TTL_MS,
  );
  return { locked: result.fails >= LOGIN_MAX_FAILS, fails: result.fails };
}

export async function clearLoginFailures(identifier: string): Promise<void> {
  const db = await pg();
  await db.setLoginLimit(loginLimitKey(identifier), 0, 0, 0);
}

function passwordChangeLimitKey(userId: string): string {
  // Separate namespace from login keys; still one-way and never a raw identity.
  return loginLimitKey(`password-change:${userId}`);
}

export async function checkPasswordChangeLock(userId: string): Promise<{ locked: boolean }> {
  const db = await pg();
  const row = await db.getLoginLimit(passwordChangeLimitKey(userId));
  const now = Date.now();
  return { locked: Boolean(row && row.lockedUntil > now) };
}

export async function recordPasswordChangeFailure(userId: string): Promise<{ locked: boolean }> {
  const db = await pg();
  const result = await db.incrementLoginLimit(
    passwordChangeLimitKey(userId),
    Date.now(),
    LOGIN_MAX_FAILS,
    LOGIN_LOCK_MS,
    LOGIN_ENTRY_TTL_MS,
  );
  return { locked: result.fails >= LOGIN_MAX_FAILS };
}

export async function clearPasswordChangeFailures(userId: string): Promise<void> {
  const db = await pg();
  await db.setLoginLimit(passwordChangeLimitKey(userId), 0, 0, 0);
}

/**
 * Completes a temporary-password challenge. The current password is verified
 * against the stored hash first; the hash change, flag clearing and session
 * revocation happen atomically. A fresh session is issued afterwards.
 */
export async function changeOwnPassword(
  userId: string,
  currentPassword: string,
  newPassword: string,
): Promise<PasswordChangeResult> {
  const policyError = checkPasswordPolicy(newPassword);
  if (policyError === "too_long") {
    return { ok: false, status: 400, error: "Password must be at most 128 characters." };
  }
  if (policyError) {
    return { ok: false, status: 400, error: "Password must be at least 8 characters." };
  }
  const credential = await readCredentialState(userId);
  if (!credential || !isCredentialFormat(credential.passwordHash)) {
    return { ok: false, status: 401, error: "The current password is incorrect." };
  }
  if (!verifyPassword(currentPassword, credential.passwordHash)) {
    return { ok: false, status: 401, error: "The current password is incorrect." };
  }
  const db = await pg();
  await db.setPassword(userId, hashPassword(newPassword), { temporary: false });
  await startSession(userId);
  return { ok: true };
}

export async function startSession(userId: string) {
  const db = await pg();
  const token = await db.startSession(userId);
  (await cookies()).set(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_DAYS * 86400,
  });
}

export async function endSession() {
  const store = await cookies();
  const token = store.get(COOKIE)?.value;
  if (token) {
    const db = await pg();
    await db.endSession(token);
  }
  store.delete(COOKIE);
}

/** Revokes every session for a user. Used after deactivation/demotion. */
export async function revokeUserSessions(userId: string): Promise<void> {
  const db = await pg();
  await db.revokeUserSessions(userId);
}

/**
 * Returns the signed-in, still-active user. By default a user whose temporary
 * password has not been changed is treated as unauthenticated, so every normal
 * API fails closed until the challenge is completed. The password-change
 * endpoint opts in with `allowPasswordChange`.
 */
export async function sessionUser(options: { allowPasswordChange?: boolean } = {}) {
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const db = await pg();
  const user = await db.sessionUser(token);
  if (!user) return null;
  if (!options.allowPasswordChange) {
    const credential = await readCredentialState(user.id);
    if (credential?.mustChange) return null;
  }
  return user;
}
