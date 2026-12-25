import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Failed logins are not kept in a process-local map: that design reset on
// every process restart and multiplied the attempt budget per app instance.
// The lockout lives in the shared PostgreSQL credential store, is keyed by a
// one-way digest of the normalized identifier, and expires on a server-side clock.

const AUTH = readFileSync(fileURLToPath(new URL("../lib/auth.ts", import.meta.url)), "utf8");
const ROUTE = readFileSync(
  fileURLToPath(new URL("../app/api/auth/[action]/route.ts", import.meta.url)),
  "utf8",
);

test("login lockout is persisted in the shared store, not a process-local map", () => {
  assert.match(AUTH, /getLoginLimit|setLoginLimit/, "lockout must use the shared PostgreSQL login limit store");
  assert.match(AUTH, /export async function checkLoginLock/, "lock state is read from the store");
  assert.match(AUTH, /export async function recordLoginFailure/, "failures are written to the store");
  assert.match(AUTH, /export async function clearLoginFailures/, "successful login clears the store record");
  assert.ok(!/const attempts = new Map/.test(AUTH), "no in-memory attempt map may remain");
  assert.ok(!/ATTEMPT_TTL/.test(AUTH), "obsolete process-local TTL constant must be gone");
});

test("identifier never appears in the lockout store or logs", () => {
  assert.match(AUTH, /loginLimitKey\(identifier: string\)/, "identifiers are transformed before persistence");
  assert.match(AUTH, /createHash\("sha256"\)/, "the lockout key is one-way");
  assert.match(AUTH, /loginKey\(identifier\)/, "the normalized professional identity is hashed");
  assert.match(AUTH, /loginLimitKey\(identifier\)/, "only a derived lockout key is persisted");
  assert.match(AUTH, /getLoginLimit\(key\)/, "lockout reads use the hashed key only");
  assert.ok(!/login_limits[\s\S]{0,200}\.run\(identifier/.test(AUTH), "raw identifiers must not be written to login_limits");
});

test("active locks reject; expired records start a fresh count", () => {
  assert.match(AUTH, /LOGIN_MAX_FAILS = 5/, "the shared lock threshold remains five failures");
  assert.match(AUTH, /LOGIN_LOCK_MS = 10 \* 60 \* 1000/, "the lock duration remains ten minutes");
  assert.match(AUTH, /LOGIN_ENTRY_TTL_MS = 30 \* 60 \* 1000/, "idle records expire after thirty minutes");
  assert.match(AUTH, /lockedUntil > now\) return \{ locked: true/, "an active lock rejects");
  assert.match(AUTH, /seenAt < now - LOGIN_ENTRY_TTL_MS\) return \{ locked: false, fails: 0 \}/, "an expired record resets the count");
  assert.match(AUTH, /incrementLoginLimit\(/, "the counter is incremented atomically in one PostgreSQL statement");
});

test("PostgreSQL is the sole lockout backend", () => {
  assert.match(AUTH, /assertPostgresRuntimeConfig\(\)/, "lockout must require PostgreSQL runtime");
  assert.match(AUTH, /db\.getLoginLimit\(key\)/, "PostgreSQL reads the shared limit row");
  assert.match(AUTH, /db\.incrementLoginLimit\(/, "PostgreSQL atomically increments failure state");
  assert.ok(!/postgresModeEnabled\(\)/.test(AUTH), "no SQLite/PG dual-backend lockout selection should remain");
  assert.ok(!/better-sqlite3|PIDS_TEST_DB/.test(AUTH), "no SQLite lockout path should remain");
});

test("the login route stops credential work for a locked identifier", () => {
  const login = ROUTE.slice(ROUTE.indexOf('if (action === "login")'), ROUTE.indexOf('if (action === "password-change")'));
  const lock = login.indexOf("checkLoginLock");
  const reject = login.indexOf("Too many failed attempts. Try again later.");
  const resolve = login.indexOf("resolveUserByIdentifier");
  const verify = login.indexOf("verifyPassword");
  assert.ok(lock > -1 && resolve > lock, "the lock check must precede account resolution");
  assert.ok(reject > lock && resolve > reject, "a locked request is rejected before user lookup");
  assert.ok(verify > resolve, "credential verification happens only after an unlocked lookup");
  assert.match(login, /Wrong user or password\./, "login failures keep the generic message");
});

test("password-change guesses use the same shared lockout store", () => {
  assert.match(AUTH, /passwordChangeLimitKey/, "password-change failures use a derived key");
  assert.match(AUTH, /checkPasswordChangeLock/, "password-change checks the shared lock before work");
  assert.match(AUTH, /recordPasswordChangeFailure/, "password-change failures increment the shared counter");
  assert.match(AUTH, /clearPasswordChangeFailures/, "successful password change clears the counter");
  const change = ROUTE.slice(ROUTE.indexOf('if (action === "password-change")'), ROUTE.indexOf('if (action === "accounts")'));
  assert.ok(change.indexOf("checkPasswordChangeLock") < change.indexOf("changeOwnPassword"));
  assert.match(change, /result\.status === 401 && \(await recordPasswordChangeFailure/);
  assert.match(change, /clearPasswordChangeFailures\(me\.id\)/);
});
