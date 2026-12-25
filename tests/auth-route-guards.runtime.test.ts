import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

// RUNTIME verification of app/api/auth/[action]/route.ts.
//
// The route source is copied to a temp dir and its lib imports are redirected
// to fakes, so the route's OWN code executes without opening the live database.
// The request guard is the REAL lib/request-guard.ts, so origin/content-type/
// body-cap behavior here is the production implementation.

const ROUTE_SRC = readFileSync(fileURLToPath(new URL("../app/api/auth/[action]/route.ts", import.meta.url)), "utf8");

const tmpDir = path.join(fileURLToPath(new URL(".", import.meta.url)), ".auth-route-runtime");
mkdirSync(tmpDir, { recursive: true });
const ROUTE_COPY = path.join(tmpDir, "route.ts");
const FAKE_DB = path.join(tmpDir, "fake-db.ts");
const FAKE_AUTH = path.join(tmpDir, "fake-auth.ts");
const FAKE_SETUP = path.join(tmpDir, "fake-setup-route.ts");
const FAKE_LIMIT = path.join(tmpDir, "fake-setup-limit.ts");

const calls: string[] = [];

type StoredUser = { id: string; name: string; role: string; active: boolean; username?: string; email?: string };
const users: StoredUser[] = [
  { id: "u-1", name: "Owner Name", role: "Super Admin", active: true, username: "owner", email: "owner@example.com" },
  { id: "u-2", name: "Store Manager", role: "Manager", active: true, username: "manager", email: "manager@example.com" },
];

writeFileSync(FAKE_DB, `
export const sql = {
  prepare(q) {
    globalThis.__calls.push("sql.prepare:" + q);
    return {
      get: () => ({ password_hash: "sc:hash" }),
      all: () => [],
      run: () => ({}),
    };
  },
};
export function loadState() {
  return { json: globalThis.__stateJson ?? "{}", version: 1 };
}
export function readUsers() { return ${JSON.stringify(users)}; }
export function saveState(json, version) {
  globalThis.__calls.push("saveState:" + version);
  return { ok: true, version: version + 1 };
}
`);

writeFileSync(FAKE_AUTH, `
export async function sessionUser(options = {}) {
  globalThis.__calls.push("sessionUser:" + (options.allowPasswordChange ? "change" : "normal"));
  return globalThis.__sessionUser ?? null;
}
export function setPassword(id, pw) { globalThis.__calls.push("setPassword:" + id + ":" + pw); }
export async function startSession(id) { globalThis.__calls.push("startSession:" + id); }
export async function endSession() { globalThis.__calls.push("endSession"); }
export function verifyPassword(pw, hash) {
  globalThis.__calls.push("verifyPassword");
  return globalThis.__verifyOk !== false;
}
export function checkPasswordPolicy(pw) { return pw.length > 128 ? "too_long" : pw.length < 8 ? "too_short" : null; }
export function assertPostgresRuntimeConfig() { /* pg-only test fake */ }
export function postgresModeEnabled() { return true; }
export async function resolveUserByIdentifier(identifier) {
  globalThis.__calls.push("resolve:" + identifier);
  return globalThis.__resolvedUser ?? null;
}
export async function readCredentialState(userId) {
  globalThis.__calls.push("credential:" + userId);
  return globalThis.__credential ?? { passwordHash: "sc:hash", mustChange: false, isTemporary: false };
}
export async function checkLoginLock(identifier) {
  globalThis.__calls.push("checkLock:" + identifier);
  return globalThis.__loginLock ?? { locked: false, fails: 0 };
}
export async function checkPasswordChangeLock(userId) {
  globalThis.__calls.push("checkPasswordChangeLock:" + userId);
  return globalThis.__passwordChangeLock ?? { locked: false, fails: 0 };
}
export async function recordPasswordChangeFailure(userId) {
  globalThis.__calls.push("recordPasswordChangeFailure:" + userId);
  return { locked: false, fails: 1 };
}
export async function clearPasswordChangeFailures(userId) {
  globalThis.__calls.push("clearPasswordChangeFailures:" + userId);
}
export async function recordLoginFailure(identifier) {
  globalThis.__calls.push("recordFailure:" + identifier);
  return { locked: false, fails: 1 };
}
export async function clearLoginFailures(identifier) {
  globalThis.__calls.push("clearFailures:" + identifier);
}
export async function changeOwnPassword(userId, current, next) {
  globalThis.__calls.push("changeOwnPassword:" + userId);
  return globalThis.__changeResult ?? { ok: true };
}
export async function revokeUserSessions(userId) {
  globalThis.__calls.push("revokeUserSessions:" + userId);
}
`);

writeFileSync(FAKE_SETUP, `
export async function handleSetupRequest(req, deps) {
  globalThis.__calls.push("handleSetupRequest");
  return { body: { ok: true }, status: 200 };
}
`);
writeFileSync(FAKE_LIMIT, `
export function makeLimiter(db) {
  globalThis.__calls.push("makeLimiter");
  return { check: () => ({ allowed: true }), failure: () => {}, success: () => {} };
}
`);
const FAKE_DB_PG = path.join(tmpDir, "fake-db-pg.ts");
writeFileSync(FAKE_DB_PG, `
export async function initializeSchema() { globalThis.__calls.push("pg.initializeSchema"); }
export async function makePostgresSetupLimiter() { globalThis.__calls.push("makeLimiter"); return { check: () => ({ allowed: true }), failure: () => {}, success: () => {} }; }
export async function runPostgresSetup() { globalThis.__calls.push("handleSetupRequest"); return { body: { ok: true }, status: 200 }; }
`);
// Rewrite the route's imports; the request-guard import resolves to the REAL
// module (tests/.auth-route-runtime/ -> ../../lib/request-guard.ts).
const rewritten = ROUTE_SRC
  .replace('from "next/server"', 'from "./fake-next-server.ts"')
  .replace('from "../../../../lib/db"', 'from "./fake-db.ts"')
  .replace('from "../../../../lib/auth"', 'from "./fake-auth.ts"')
  .replace('from "../../../../lib/setup"', 'from "../../lib/setup.ts"')
  .replace('from "../../../../lib/setup-route"', 'from "./fake-setup-route.ts"')
  .replace('from "../../../../lib/setup-limit"', 'from "./fake-setup-limit.ts"')
  .replace('from "../../../../lib/request-guard"', 'from "../../lib/request-guard.ts"')
  .replace('from "../../../../lib/db-runtime"', 'from "./fake-db.ts"')
  .replace('from "../../../../lib/db-pg.ts"', 'from "./fake-db-pg.ts"')
  .replace('import("../../../../lib/db-pg.ts")', 'import("./fake-db-pg.ts")')
  .replace('from "../../../../lib/validate-state"', 'from "../../lib/validate-state.ts"')
  .replace('from "../../../../lib/account-management"', 'from "../../lib/account-management.ts"');
assert.ok(!rewritten.includes('../../../../lib/db"'), "lib/db must be redirected");
assert.ok(!rewritten.includes('../../../../lib/auth"'), "lib/auth must be redirected");
assert.ok(!rewritten.includes('../../../../lib/setup-route"'), "lib/setup-route must be redirected");
assert.ok(!rewritten.includes('../../../../lib/validate-state"'), "lib/validate-state must be redirected");
assert.ok(!rewritten.includes('../../../../lib/account-management"'), "lib/account-management must be redirected");
assert.ok(rewritten.includes('from "../../lib/request-guard.ts"'), "the REAL request-guard must be used");
writeFileSync(ROUTE_COPY, rewritten);
writeFileSync(path.join(tmpDir, "fake-next-server.ts"), `
export const NextResponse = {
  json(data, { status = 200 } = {}) {
    return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  },
};
`);

const g = globalThis as unknown as {
  __calls: string[];
  __sessionUser: unknown;
  __verifyOk?: boolean;
  __resolvedUser?: unknown;
  __credential?: { passwordHash: string; mustChange: boolean; isTemporary: boolean };
  __loginLock?: { locked: boolean; fails: number };
  __passwordChangeLock?: { locked: boolean; fails: number };
  __changeResult?: unknown;
  __stateJson?: string;
};
g.__calls = calls;
g.__sessionUser = null;
g.__verifyOk = true;

const route = (await import(pathToFileURL(ROUTE_COPY).href)) as {
  GET(req: Request, ctx: { params: Promise<{ action: string }> }): Promise<Response>;
  POST(req: Request, ctx: { params: Promise<{ action: string }> }): Promise<Response>;
};

const SA = { id: "u-1", name: "Owner Name", role: "Super Admin", active: true };
const SUB = { id: "u-2", name: "Store Manager", role: "Manager", active: true };
const ACTIVE_CREDENTIAL = { passwordHash: "sc:hash", mustChange: false, isTemporary: false };
const TEMPORARY_CREDENTIAL = { passwordHash: "sc:hash", mustChange: true, isTemporary: true };

function as(user: unknown) {
  g.__sessionUser = user;
}

function resetGlobals() {
  calls.length = 0;
  g.__sessionUser = null;
  g.__verifyOk = true;
  g.__resolvedUser = SA;
  g.__credential = ACTIVE_CREDENTIAL;
  g.__loginLock = undefined;
  g.__passwordChangeLock = undefined;
  g.__changeResult = undefined;
  g.__stateJson = undefined;
}

const req = (url: string, init?: RequestInit) => new Request(url, init);

/* ---- GET bootstrap endpoints ---- */

test("RUNTIME: GET action=session stays public with the password-challenge flag", async () => {
  resetGlobals();
  const res = await route.GET(req("https://app.test/api/auth/session"), { params: Promise.resolve({ action: "session" }) });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { user: null, passwordChangeRequired: false, setupNeeded: true });
  assert.ok(calls.includes("sessionUser:change"), "session probe must allow the password challenge");
});

test("RUNTIME: a temporary-password session is reported but cannot use normal APIs", async () => {
  resetGlobals();
  as(SA);
  g.__credential = TEMPORARY_CREDENTIAL;
  const res = await route.GET(req("https://app.test/api/auth/session"), { params: Promise.resolve({ action: "session" }) });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { user: { id: SA.id, name: SA.name, role: SA.role }, passwordChangeRequired: true, setupNeeded: true });
});

test("RUNTIME: GET action=users no longer enumerates accounts", async () => {
  resetGlobals();
  const res = await route.GET(req("https://app.test/api/auth/users"), { params: Promise.resolve({ action: "users" }) });
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "Not found." });
});

/* ---- login: identifier + password, generic errors, persistent lockout ---- */

test("RUNTIME: login by professional identifier returns the user and challenge flag", async () => {
  resetGlobals();
  const res = await route.POST(req("https://app.test/api/auth/login", {
    method: "POST",
    headers: { origin: "https://app.test", "content-type": "application/json" },
    body: JSON.stringify({ identifier: "owner@example.com", password: "correct-password" }),
  }), { params: Promise.resolve({ action: "login" }) });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { user: { id: "u-1", name: "Owner Name", role: "Super Admin" }, passwordChangeRequired: false });
  assert.ok(calls.includes("resolve:owner@example.com"), "identifier must be resolved server-side");
  assert.ok(calls.includes("verifyPassword"), "credentials were verified");
  assert.ok(calls.includes("startSession:u-1"), "session was started");
});

test("RUNTIME: login with a temporary password succeeds but reports the forced change", async () => {
  resetGlobals();
  g.__credential = TEMPORARY_CREDENTIAL;
  const res = await route.POST(req("https://app.test/api/auth/login", {
    method: "POST",
    headers: { origin: "https://app.test", "content-type": "application/json" },
    body: JSON.stringify({ identifier: "owner", password: "temporary-password" }),
  }), { params: Promise.resolve({ action: "login" }) });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { user: { id: "u-1", name: "Owner Name", role: "Super Admin" }, passwordChangeRequired: true });
});

test("RUNTIME: login cross-origin -> 403 before credential work", async () => {
  resetGlobals();
  const res = await route.POST(req("https://app.test/api/auth/login", {
    method: "POST",
    headers: { origin: "https://evil.example", "content-type": "application/json" },
    body: JSON.stringify({ identifier: "owner", password: "x" }),
  }), { params: Promise.resolve({ action: "login" }) });
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: "Cross-origin request rejected." });
  assert.ok(!calls.includes("verifyPassword"), "no credential work for cross-origin");
});

test("RUNTIME: login wrong content-type -> 400, body never read", async () => {
  resetGlobals();
  const res = await route.POST(req("https://app.test/api/auth/login", {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: "identifier=owner",
  }), { params: Promise.resolve({ action: "login" }) });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "Content-Type must be application/json." });
  assert.ok(!calls.includes("verifyPassword"));
});

test("RUNTIME: login oversized body -> 413 (8 KB auth cap, streamed)", async () => {
  resetGlobals();
  const res = await route.POST(req("https://app.test/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "x".repeat(8 * 1024 + 1),
  }), { params: Promise.resolve({ action: "login" }) });
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { error: "Request body too large." });
  assert.ok(!calls.includes("verifyPassword"), "no credential work for oversized body");
});

test("RUNTIME: malformed JSON, wrong password and lockout all use generic errors", async () => {
  resetGlobals();
  const bad = await route.POST(req("https://app.test/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not json",
  }), { params: Promise.resolve({ action: "login" }) });
  assert.equal(bad.status, 400);
  assert.deepEqual(await bad.json(), { error: "Invalid JSON." });

  resetGlobals();
  g.__verifyOk = false;
  const wrong = await route.POST(req("https://app.test/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ identifier: "owner", password: "wrong-password" }),
  }), { params: Promise.resolve({ action: "login" }) });
  assert.equal(wrong.status, 401);
  assert.deepEqual(await wrong.json(), { error: "Wrong user or password." });
  assert.ok(calls.includes("recordFailure:owner"), "failure must be persisted atomically");

  resetGlobals();
  g.__loginLock = { locked: true, fails: 5 };
  const locked = await route.POST(req("https://app.test/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ identifier: "owner", password: "anything" }),
  }), { params: Promise.resolve({ action: "login" }) });
  assert.equal(locked.status, 429);
  assert.deepEqual(await locked.json(), { error: "Too many failed attempts. Try again later." });
  assert.ok(!calls.includes("verifyPassword"), "lockout stops credential work");
});

/* ---- password lifecycle ---- */

test("RUNTIME: password-change requires a scoped temporary-password session", async () => {
  resetGlobals();
  const anonymous = await route.POST(req("https://app.test/api/auth/password-change", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ currentPassword: "old", newPassword: "new-password-1" }),
  }), { params: Promise.resolve({ action: "password-change" }) });
  assert.equal(anonymous.status, 401);
  assert.ok(!calls.includes("changeOwnPassword:u-1"));

  resetGlobals();
  as(SA);
  g.__credential = TEMPORARY_CREDENTIAL;
  const ok = await route.POST(req("https://app.test/api/auth/password-change", {
    method: "POST",
    headers: { origin: "https://app.test", "content-type": "application/json" },
    body: JSON.stringify({ currentPassword: "temporary-password", newPassword: "permanent-password-1" }),
  }), { params: Promise.resolve({ action: "password-change" }) });
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true });
  assert.ok(calls.includes("sessionUser:change"), "normal session guard must not block the challenge");
  assert.ok(calls.includes("changeOwnPassword:u-1"));
  assert.ok(calls.includes("clearPasswordChangeFailures:u-1"), "a successful change clears the failure counter");

  resetGlobals();
  as(SA);
  g.__changeResult = { ok: false, status: 401, error: "The current password is incorrect." };
  const wrong = await route.POST(req("https://app.test/api/auth/password-change", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ currentPassword: "bad", newPassword: "permanent-password-1" }),
  }), { params: Promise.resolve({ action: "password-change" }) });
  assert.equal(wrong.status, 401);
  assert.deepEqual(await wrong.json(), { error: "The current password is incorrect." });
  assert.ok(calls.includes("recordPasswordChangeFailure:u-1"), "a wrong current password must increment the change-failure counter");

  resetGlobals();
  as(SA);
  g.__credential = TEMPORARY_CREDENTIAL;
  g.__passwordChangeLock = { locked: true, fails: 5 };
  const locked = await route.POST(req("https://app.test/api/auth/password-change", {
    method: "POST",
    headers: { origin: "https://app.test", "content-type": "application/json" },
    body: JSON.stringify({ currentPassword: "temporary-password", newPassword: "permanent-password-1" }),
  }), { params: Promise.resolve({ action: "password-change" }) });
  assert.equal(locked.status, 429);
  assert.deepEqual(await locked.json(), { error: "Too many failed attempts. Try again later." });
  assert.ok(!calls.includes("changeOwnPassword:u-1"), "lockout stops credential work");
});

/* ---- logout: bodyless, origin-gated only ---- */

test("RUNTIME: logout is bodyless — no JSON content-type or body required", async () => {
  resetGlobals();
  as(SA);
  const res = await route.POST(req("https://app.test/api/auth/logout", { method: "POST" }), {
    params: Promise.resolve({ action: "logout" }),
  });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.ok(calls.includes("endSession"), "session invalidated");
});

test("RUNTIME: logout cross-origin -> 403, session NOT ended", async () => {
  resetGlobals();
  as(SA);
  const res = await route.POST(req("https://app.test/api/auth/logout", {
    method: "POST",
    headers: { origin: "https://evil.example" },
  }), { params: Promise.resolve({ action: "logout" }) });
  assert.equal(res.status, 403);
  assert.ok(!calls.includes("endSession"), "logout must not run cross-origin");
});

/* ---- password: Super Admin authorization BEFORE any body work ---- */

test("RUNTIME: password anonymous/non-SA -> 403 before origin/body work", async () => {
  resetGlobals();
  for (const actor of [null, SUB]) {
    calls.length = 0;
    as(actor);
    const res = await route.POST(req("https://app.test/api/auth/password", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: "whatever",
    }), { params: Promise.resolve({ action: "password" }) });
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: "Only the Super Admin can set passwords." });
    assert.ok(!calls.includes("setPassword"), "no password write");
  }
});

test("RUNTIME: password SA happy path creates a temporary credential", async () => {
  resetGlobals();
  as(SA);
  const res = await route.POST(req("https://app.test/api/auth/password", {
    method: "POST",
    headers: { origin: "https://app.test", "content-type": "application/json" },
    body: JSON.stringify({ userId: "u-2", password: "new-password-123" }),
  }), { params: Promise.resolve({ action: "password" }) });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, temporary: true });
  assert.ok(calls.includes("setPassword:u-2:new-password-123"));
});

test("RUNTIME: password short password -> 400, unknown user -> 404 (generic message)", async () => {
  resetGlobals();
  as(SA);
  const short = await route.POST(req("https://app.test/api/auth/password", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userId: "u-1", password: "short" }),
  }), { params: Promise.resolve({ action: "password" }) });
  assert.equal(short.status, 400);
  assert.deepEqual(await short.json(), { error: "Password must be at least 8 characters." });

  const missing = await route.POST(req("https://app.test/api/auth/password", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userId: "no-such-user", password: "long-enough-123" }),
  }), { params: Promise.resolve({ action: "password" }) });
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "Unable to update that account." });
  assert.ok(!calls.some((c) => c.startsWith("setPassword")), "no write on invalid input");
});

test("RUNTIME: password cross-origin -> 403 even for Super Admin", async () => {
  resetGlobals();
  as(SA);
  const res = await route.POST(req("https://app.test/api/auth/password", {
    method: "POST",
    headers: { origin: "https://evil.example", "content-type": "application/json" },
    body: JSON.stringify({ userId: "u-1", password: "new-password-123" }),
  }), { params: Promise.resolve({ action: "password" }) });
  assert.equal(res.status, 403);
  assert.ok(!calls.some((c) => c.startsWith("setPassword")), "no write cross-origin");
});

/* ---- administrator-owned account lifecycle ---- */

const STATE_ARRAY_KEYS = [
  "companies", "departments", "employees", "vendors", "products", "receipts",
  "issues", "returns", "adjustments", "damages", "assets", "ledger",
  "approvals", "audit",
];

function accountStateJson(users: Record<string, unknown>[]) {
  const state: Record<string, unknown> = {
    users,
    perms: {},
    counters: {},
    settings: { companyName: "Real Capital" },
  };
  for (const key of STATE_ARRAY_KEYS) state[key] = [];
  return JSON.stringify(state);
}

const REGISTRY = [
  { id: "u-1", name: "Owner Name", role: "Super Admin", active: true, username: "owner", email: "owner@example.com" },
  { id: "u-2", name: "Store Manager", role: "Manager", active: true, username: "manager", email: "manager@example.com" },
];

test("RUNTIME: account creation requires a session and same-origin request", async () => {
  resetGlobals();
  const anonymous = await route.POST(req("https://app.test/api/auth/accounts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "New User", role: "Manager", username: "new.user", email: "new@example.com", password: "temporary-123" }),
  }), { params: Promise.resolve({ action: "accounts" }) });
  assert.equal(anonymous.status, 401);

  resetGlobals();
  as(SA);
  const cross = await route.POST(req("https://app.test/api/auth/accounts", {
    method: "POST",
    headers: { origin: "https://evil.example", "content-type": "application/json" },
    body: JSON.stringify({ name: "New User", role: "Manager", username: "new.user", email: "new@example.com", password: "temporary-123" }),
  }), { params: Promise.resolve({ action: "accounts" }) });
  assert.equal(cross.status, 403);
  assert.ok(!calls.some((c) => c.startsWith("setPassword")));
});

test("RUNTIME: account creation writes a temporary credential and server-owned audit", async () => {
  resetGlobals();
  as(SA);
  g.__stateJson = accountStateJson(REGISTRY);
  const res = await route.POST(req("https://app.test/api/auth/accounts", {
    method: "POST",
    headers: { origin: "https://app.test", "content-type": "application/json" },
    body: JSON.stringify({
      name: "New User", role: "Manager", employeeId: "",
      username: "new.user", email: "new@example.com", password: "temporary-123",
    }),
  }), { params: Promise.resolve({ action: "accounts" }) });
  assert.equal(res.status, 201);
  const body = await res.json() as { ok: boolean; temporary: boolean; user: { username: string; email: string } };
  assert.equal(body.ok, true);
  assert.equal(body.temporary, true);
  assert.equal(body.user.username, "new.user");
  assert.ok(calls.some((c) => c.startsWith("setPassword:u-")), "created account receives a credential");
  assert.ok(calls.includes("saveState:1"), "user registry is persisted");
});

test("RUNTIME: a Super Admin cannot deactivate their own account", async () => {
  resetGlobals();
  as(SA);
  g.__stateJson = accountStateJson(REGISTRY);
  const res = await route.POST(req("https://app.test/api/auth/account-update", {
    method: "POST",
    headers: { origin: "https://app.test", "content-type": "application/json" },
    body: JSON.stringify({ userId: "u-1", active: false }),
  }), { params: Promise.resolve({ action: "account-update" }) });
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: "You cannot change your own role, status or backup access." });
  assert.ok(!calls.some((c) => c.startsWith("revokeUserSessions")), "no session revocation for a rejected change");
  assert.ok(!calls.some((c) => c.startsWith("saveState")), "no state write for a rejected change");
});

test("RUNTIME: deactivation is hierarchy-checked, audited and revokes sessions", async () => {
  resetGlobals();
  as(SA);
  g.__stateJson = accountStateJson(REGISTRY);
  const res = await route.POST(req("https://app.test/api/auth/account-update", {
    method: "POST",
    headers: { origin: "https://app.test", "content-type": "application/json" },
    body: JSON.stringify({ userId: "u-2", active: false }),
  }), { params: Promise.resolve({ action: "account-update" }) });
  assert.equal(res.status, 200);
  assert.ok(calls.includes("revokeUserSessions:u-2"), "deactivation revokes all sessions");
  assert.ok(calls.includes("saveState:1"), "deactivation is persisted");
});

/* ---- setup: origin gate BEFORE the limiter-first handler ---- */

test("RUNTIME: setup cross-origin -> 403, handler never dispatched", async () => {
  resetGlobals();
  const res = await route.POST(req("https://app.test/api/auth/setup", {
    method: "POST",
    headers: { origin: "https://evil.example", "content-type": "application/json" },
    body: "{}",
  }), { params: Promise.resolve({ action: "setup" }) });
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: "Cross-origin request rejected." });
  assert.ok(!calls.includes("handleSetupRequest"), "limiter/handler never reached");
  assert.ok(!calls.includes("makeLimiter"), "limiter never constructed");
});

test("RUNTIME: setup same-origin dispatches to the handler unchanged", async () => {
  resetGlobals();
  const res = await route.POST(req("https://app.test/api/auth/setup", {
    method: "POST",
    headers: { origin: "https://app.test", "content-type": "application/json" },
    body: JSON.stringify({ password: "setup-password-123", state: "{}" }),
  }), { params: Promise.resolve({ action: "setup" }) });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
  assert.ok(calls.includes("makeLimiter"), "limiter built inside the handler");
  assert.ok(calls.includes("handleSetupRequest"), "handler dispatched");
});

/* ---- unknown actions fail closed ---- */

test("RUNTIME: unknown action -> 404 without any body work", async () => {
  resetGlobals();
  const res = await route.POST(req("https://app.test/api/auth/bogus", {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: "garbage",
  }), { params: Promise.resolve({ action: "bogus" }) });
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "Not found." });
  assert.ok(!calls.includes("verifyPassword"));
  assert.ok(!calls.includes("endSession"));
  assert.ok(!calls.includes("handleSetupRequest"));
});

after(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});
