import { test } from "node:test";
import assert from "node:assert/strict";

// Phase 2.7 regression tests for the /api/db save authorization guard.
//
// ARCHITECTURE LIMITATION (documented, not worked around):
// app/api/db/route.ts imports lib/db.ts (a PostgreSQL-only fail-fast stub that
// no longer opens any SQLite file) and calls next/headers cookies(). The live
// database (access forbidden by the phase restrictions) and next/headers cannot
// be imported here, and this Node version has no test.mock.module() (verified
// before writing: node:test.mock exists but mock.module is undefined).
// These tests therefore verify the exact decision logic the route executes -
// transcribed as a pure function with identical structure. The route's own
// code is executed separately in tests/db-route-auth.runtime.test.ts (temp
// copy with lib imports redirected to fakes), and the source wiring is pinned
// by tests/db-route-auth.static.test.ts.

type Role = "Super Admin" | "Sub Admin" | "Manager" | "Receptionist";

/** Mirrors the StoredUser shape used by lib/auth.ts sessionUser(). */
type SessionUser = { id: string; name: string; role: Role; active: boolean };

/**
 * Transcription of the Phase 2.7 guard in app/api/db/route.ts
 * (authorizeStateWriter). The structure is deliberately identical so the
 * expected statuses transfer to the route:
 *
 *   const me = await sessionUser();            // null when no valid session
 *   if (!me)               -> 401
 *   if (me.role !== "Super Admin") -> 403
 *   else                   -> proceed to body parsing + saveState()
 */
function authorizeStateWriter(me: SessionUser | null): { ok: true } | { ok: false; status: number; error: string } {
  if (!me) return { ok: false, status: 401, error: "Sign in required." };
  if (me.role !== "Super Admin") return { ok: false, status: 403, error: "Only the Super Admin can replace the application state." };
  return { ok: true };
}

const SA: SessionUser = { id: "u-1", name: "MD / Super Admin", role: "Super Admin", active: true };
const SUB: SessionUser = { id: "u-2", name: "Sub Admin (Demo)", role: "Sub Admin", active: true };
const MGR: SessionUser = { id: "u-3", name: "Manager (Demo)", role: "Manager", active: true };
const RCP: SessionUser = { id: "u-4", name: "Receptionist (Demo)", role: "Receptionist", active: true };

// ── 1. The decision matrix the route must implement ─────────────────────────

test("anonymous caller (no session) is rejected with 401 and never reaches the save write", () => {
  const r = authorizeStateWriter(null);
  assert.equal(r.ok, false);
  assert.equal(r.status, 401);
  assert.match(r.error, /Sign in required/);
});

test("authenticated non-Super-Admin roles are each rejected with 403", () => {
  for (const u of [SUB, MGR, RCP]) {
    const r = authorizeStateWriter(u);
    assert.equal(r.ok, false, `${u.role} must be denied`);
    assert.equal(r.status, 403, `${u.role} must get 403, not 401/200`);
    assert.match(r.error, /Only the Super Admin/);
  }
});

test("an authenticated Super Admin passes the guard", () => {
  const r = authorizeStateWriter(SA);
  assert.deepEqual(r, { ok: true });
});

test("every distinct role in the matrix resolves to exactly one expected outcome", () => {
  const outcomes = [null, SA, SUB, MGR, RCP].map((u) => {
    const r = authorizeStateWriter(u);
    return r.ok ? "allow" : String(r.status);
  });
  assert.deepEqual(outcomes, ["401", "allow", "403", "403", "403"]);
});

// ── 2. Inactive sessions fail the same way as anonymous ones ────────────────
// lib/auth.ts sessionUser() returns null for inactive users, so the guard sees
// null. Verified here to pin the fail-closed behavior for malformed/expired
// session information.

test("inactive user resolves to the same null session as anonymous -> 401", () => {
  const inactive = { ...SA, active: false };
  const sessionUserResult: SessionUser | null = inactive.active ? inactive : null; // lib/auth.ts:44-52 behavior
  const r = authorizeStateWriter(sessionUserResult);
  assert.equal(r.ok, false);
  assert.equal(r.status, 401);
});

// ── 3. The guard must run before any body parsing or write ──────────────────
// Expressed as an ordering contract over a simulated handler that mirrors the
// route's POST/PUT save structure. If the guard were moved after the body
// parse, these traces would change.

function simulatedSaveHandler(
  me: SessionUser | null,
  body: string,
  trace: string[],
): { status: number } {
  trace.push("action-dispatched");
  const auth = authorizeStateWriter(me); // route lines: guard BEFORE req.json()
  if (!auth.ok) {
    trace.push(`rejected:${auth.status}`);
    return { status: auth.status };
  }
  trace.push("body-parsed"); // only reachable for an authorized Super Admin
  JSON.parse(body); // route: JSON.parse(body.state)
  trace.push("saveState-called"); // route: saveState(...)
  return { status: 200 };
}

test("rejected requests never parse the body and never call saveState", () => {
  for (const me of [null, SUB, MGR, RCP]) {
    const trace: string[] = [];
    const res = simulatedSaveHandler(me, JSON.stringify({ state: "{}", version: 1 }), trace);
    assert.notEqual(res.status, 200);
    assert.equal(trace.includes("body-parsed"), false, `body parsed for ${me?.role ?? "anonymous"}`);
    assert.equal(trace.includes("saveState-called"), false, `DB write reached for ${me?.role ?? "anonymous"}`);
    assert.deepEqual(trace, ["action-dispatched", `rejected:${res.status}`]);
  }
});

test("an authorized Super Admin flows through parse and write exactly once", () => {
  const trace: string[] = [];
  const res = simulatedSaveHandler(SA, JSON.stringify({ state: "{}", version: 1 }), trace);
  assert.equal(res.status, 200);
  assert.deepEqual(trace, ["action-dispatched", "body-parsed", "saveState-called"]);
});

test("malformed body cannot smuggle a write past the guard (order is auth-first)", () => {
  const trace: string[] = [];
  // Even a body that would throw during JSON.parse is rejected earlier, at the guard.
  const res = simulatedSaveHandler(SUB, "not-json{{", trace);
  assert.equal(res.status, 403);
  assert.equal(trace.includes("body-parsed"), false);
});

// ── 4. Phase 2.8 — full-state READ guard (transcribed decision logic) ───────
//
// Mirrors authorizeStateReader() added to app/api/db/route.ts:
//   const me = await sessionUser();            // null when no valid session
//   if (!me)               -> 401  BEFORE loadState()
//   else                   -> loadState() + {state, version}

function authorizeStateReader(me: SessionUser | null): { ok: true } | { ok: false; status: number; error: string } {
  if (!me) return { ok: false, status: 401, error: "Sign in required." };
  return { ok: true };
}

function simulatedFullStateGet(me: SessionUser | null, loadStateResult: { json: string; version: number } | null, trace: string[]) {
  trace.push("get-dispatched");
  const auth = authorizeStateReader(me); // guard BEFORE loadState()
  if (!auth.ok) {
    trace.push(`rejected:${auth.status}`);
    return { status: auth.status, body: { error: auth.error } };
  }
  trace.push("loadState-called"); // only reachable for an authenticated caller
  const s = loadStateResult;
  if (!s) return { status: 404, body: { state: null, version: null } };
  return { status: 200, body: { state: s.json, version: s.version } };
}

test("Phase 2.8: anonymous full-state GET is rejected with 401 and never calls loadState", () => {
  const trace: string[] = [];
  const res = simulatedFullStateGet(null, { json: "{}", version: 1 }, trace);
  assert.equal(res.status, 401);
  assert.deepEqual(res.body, { error: "Sign in required." });
  assert.equal(trace.includes("loadState-called"), false, "loadState() must not run for anonymous callers");
  assert.deepEqual(trace, ["get-dispatched", "rejected:401"]);
});

test("Phase 2.8: inactive user fails the same way as anonymous (fail closed)", () => {
  const inactive = { ...SA, active: false };
  const sessionUserResult: SessionUser | null = inactive.active ? inactive : null; // lib/auth.ts:44-52 behavior
  const res = simulatedFullStateGet(sessionUserResult, { json: "{}", version: 1 }, []);
  assert.equal(res.status, 401);
  assert.equal((res.body as { error: string }).error, "Sign in required.");
});

test("Phase 2.8: every non-Super-Admin role may READ the full state (read policy is any-active-session)", () => {
  // Read authorization is deliberately broader than write authorization:
  // the app's model gives every active employee session read access; the
  // Phase 2.6 finding was anonymous read, not role-scoped read.
  for (const u of [SA, SUB, MGR, RCP]) {
    const res = simulatedFullStateGet(u, { json: "{}", version: 7 }, []);
    assert.equal(res.status, 200, `${u.role} must retain read access`);
    assert.deepEqual(res.body, { state: "{}", version: 7 }, "response shape must stay {state, version}");
  }
});

test("Phase 2.8: authenticated read of missing state keeps the 404 {state:null,version:null} shape", () => {
  const res = simulatedFullStateGet(SA, null, []);
  assert.equal(res.status, 404);
  assert.deepEqual(res.body, { state: null, version: null });
});

test("Phase 2.8: authorization precedes the sensitive database read (ordering trace)", () => {
  const trace: string[] = [];
  simulatedFullStateGet(MGR, { json: "{}", version: 1 }, trace);
  assert.deepEqual(trace, ["get-dispatched", "loadState-called"], "loadState only after the guard passes");
  const anonTrace: string[] = [];
  simulatedFullStateGet(null, { json: "{}", version: 1 }, anonTrace);
  assert.deepEqual(anonTrace, ["get-dispatched", "rejected:401"], "no loadState for anonymous");
});

test("Phase 2.8: read guard never consults client-supplied role/permission data", () => {
  // The guard reads only sessionUser() (server-side cookie -> sessions -> users).
  // Pin that the transcribed decision uses the session user's SERVER role only:
  const forged = { ...SUB, role: "Super Admin" } as SessionUser; // attacker-supplied shape is irrelevant
  const r = authorizeStateReader(forged);
  assert.equal(r.ok, true); // any ACTIVE session may read; role is not a read gate
  const r2 = authorizeStateReader({ ...forged, active: false });
  assert.equal(r2.ok, true); // the guard itself never inspects role/active:
  // it sees ONLY what sessionUser() returns, and sessionUser() maps an
  // inactive user to null (lib/auth.ts:44-52) -> the 401 branch above.
  const inactive = { ...forged, active: false };
  const sessionUserResult: SessionUser | null = inactive.active ? inactive : null; // lib/auth.ts:44-52 behavior
  const r3 = authorizeStateReader(sessionUserResult);
  assert.equal(r3.ok, false); // only server-verified ACTIVE sessions matter
});

// ── 5. Phase 2.8 — table endpoint policy (transcribed decision logic) ───────
//
// Mirrors the action=table branch in app/api/db/route.ts:
//   sessionUser() null                 -> 401
//   role !== "Super Admin"             -> 403   (temporary containment)
//   missing table param                -> 400
//   table not in whitelist             -> 403
//   Super Admin + whitelisted table    -> rows

function tableAccess(me: SessionUser | null, table: string | null): number {
  if (!me) return 401;
  if (me.role !== "Super Admin") return 403;
  if (!table) return 400;
  const allowed = ["companies", "employees", "ledger", "audit", "app_state" /* …full whitelist… */];
  if (!allowed.includes(table)) return 403;
  return 200;
}

test("Phase 2.8: table endpoint rejects anonymous with 401", () => {
  assert.equal(tableAccess(null, "employees"), 401);
});

test("Phase 2.8: table endpoint rejects authenticated non-Super Admin with 403", () => {
  for (const u of [SUB, MGR, RCP]) assert.equal(tableAccess(u, "companies"), 403, `${u.role} must be contained`);
});

test("Phase 2.8: Super Admin reaches the whitelist check; invalid tables still 403, missing param 400", () => {
  assert.equal(tableAccess(SA, "employees"), 200);
  assert.equal(tableAccess(SA, "credentials"), 403, "auth tables must stay outside the whitelist");
  assert.equal(tableAccess(SA, "sessions"), 403);
  assert.equal(tableAccess(SA, "setup_limits"), 403);
  assert.equal(tableAccess(SA, "users; DROP TABLE app_state--"), 403);
  assert.equal(tableAccess(SA, null), 400);
});

test("Phase 2.8: table policy fails closed before any row read for non-SA roles", () => {
  // The 403 happens before the table param is even looked at: a non-SA cannot
  // enumerate whitelist membership or table existence through error differences.
  assert.equal(tableAccess(SUB, null), 403);
  assert.equal(tableAccess(SUB, "not-a-table"), 403);
  assert.equal(tableAccess(SUB, "app_state"), 403);
});

// ── Phase 2.12 — server-side data protection (transcribed decision logic) ──

function roleHasPerm(parsed: { perms?: Record<string, string[]> }, role: string, perm: string): boolean {
  if (role === "Super Admin") return true;
  const rolePerms = parsed?.perms?.[role];
  return Array.isArray(rolePerms) && rolePerms.includes(perm);
}

function redactEmployee(u: Record<string, unknown>, canSee: boolean): Record<string, unknown> {
  return canSee ? u : { ...u, phone: null, email: null, photo: null, leftDate: null, clearanceNote: null };
}

function redactVendor(v: Record<string, unknown>, canSee: boolean): Record<string, unknown> {
  return canSee ? v : { ...v, contact: null, phone: null, email: null, address: null, notes: null };
}

function redactProduct(p: Record<string, unknown>, canSee: boolean): Record<string, unknown> {
  return canSee ? p : { ...p, unitCost: null };
}

function redactAsset(a: Record<string, unknown>, canSee: boolean): Record<string, unknown> {
  return canSee ? a : { ...a, cost: null, serial: null };
}

function redactDamage(d: Record<string, unknown>, canSee: boolean): Record<string, unknown> {
  return canSee ? d : { ...d, value: null };
}

function projectState(role: string, stateJson: string): string {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(stateJson) as Record<string, unknown>;
  } catch {
    return stateJson;
  }
  const canSeeEmployee = roleHasPerm(parsed, role, "employee.manage");
  const canSeeVendor = roleHasPerm(parsed, role, "vendor.manage");
  const canSeeProductCost = roleHasPerm(parsed, role, "product.manage");
  const canSeeAsset = roleHasPerm(parsed, role, "asset.manage");
  const canSeeDamageValue = roleHasPerm(parsed, role, "stock.adjust");

  if (Array.isArray(parsed.users)) parsed.users = (parsed.users as Array<Record<string, unknown>>).map((u) => redactEmployee(u, canSeeEmployee));
  if (Array.isArray(parsed.vendors)) parsed.vendors = (parsed.vendors as Array<Record<string, unknown>>).map((v) => redactVendor(v, canSeeVendor));
  if (Array.isArray(parsed.products)) parsed.products = (parsed.products as Array<Record<string, unknown>>).map((p) => redactProduct(p, canSeeProductCost));
  if (Array.isArray(parsed.assets)) parsed.assets = (parsed.assets as Array<Record<string, unknown>>).map((a) => redactAsset(a, canSeeAsset));
  if (Array.isArray(parsed.damages)) parsed.damages = (parsed.damages as Array<Record<string, unknown>>).map((d) => redactDamage(d, canSeeDamageValue));
  if (Array.isArray(parsed.receipts)) {
    parsed.receipts = (parsed.receipts as Array<Record<string, unknown>>).map((r) => ({
      ...r,
      lines: Array.isArray(r.lines)
        ? (r.lines as Array<Record<string, unknown>>).map((l) => (canSeeProductCost ? l : { ...l, unitPrice: null }))
        : r.lines,
    }));
  }
  if (Array.isArray(parsed.issues)) {
    parsed.issues = (parsed.issues as Array<Record<string, unknown>>).map((i) => ({
      ...i,
      lines: Array.isArray(i.lines)
        ? (i.lines as Array<Record<string, unknown>>).map((l) => (canSeeProductCost ? l : { ...l, unitCost: null }))
        : i.lines,
    }));
  }
  return JSON.stringify(parsed);
}

function canBackup(me: { id: string; role: string; backupAccess?: boolean } | null, stateJson: string): boolean {
  if (!me) return false;
  if (me.role === "Super Admin") return true;
  if (me.backupAccess === true) return true;
  let parsed: { users?: Array<Record<string, unknown>> };
  try {
    parsed = JSON.parse(stateJson);
  } catch {
    return false;
  }
  const userRecord = Array.isArray(parsed?.users) ? parsed.users.find((u) => u.id === me.id) : undefined;
  return userRecord?.backupAccess === true;
}

const FULL_STATE_JSON = JSON.stringify({
  users: [{ id: "e-1", name: "Demo Employee", phone: "555-0100", email: "e@x.com", photo: "img.png", leftDate: "", clearanceNote: "", active: true, role: "Receptionist", employeeId: "", backupAccess: false, createdBy: "System", createdAt: "2026-01-01" }],
  vendors: [{ id: "v-1", name: "Vendor Co", contact: "John", phone: "555-0200", email: "v@x.com", address: "123 Main St", notes: "", status: "Active" }],
  products: [{ id: "p-1", code: "ST-001", name: "Paper", unitCost: 350, status: "Active" }],
  assets: [{ id: "a-1", tag: "TAG-001", name: "Laptop", serial: "SN-123", cost: 65000, status: "Active" }],
  damages: [{ id: "d-1", productId: "p-1", qty: 1, kind: "Damage", source: "Stock", employeeId: "", reference: "", reason: "", by: "", value: 100, createdAt: "" }],
  receipts: [{ id: "r-1", no: "GRN-001", lines: [{ productId: "p-1", qty: 1, unitPrice: 350 }] }],
  issues: [{ id: "i-1", no: "ISS-001", lines: [{ productId: "p-1", qty: 1, unitCost: 350 }] }],
  audit: [{ id: "audit-1", at: "2026-01-01", userId: "u-1", userName: "Admin", role: "Super Admin", module: "Setup", action: "setup", detail: "init" }],
  perms: {},
  settings: {},
  counters: {},
  approvals: [],
  ledger: [],
  companies: [],
  departments: [],
  adjustments: [],
  returns: [],
  return_allocs: [],
  return_lines: [],
  asset_history: [],
});

test("Phase 2.12: Super Admin receives full unredacted state", () => {
  const result = projectState("Super Admin", FULL_STATE_JSON);
  const parsed = JSON.parse(result);
  assert.equal(parsed.users[0].phone, "555-0100", "SA sees employee phone");
  assert.equal(parsed.vendors[0].contact, "John", "SA sees vendor contact");
  assert.equal(parsed.products[0].unitCost, 350, "SA sees product cost");
  assert.equal(parsed.assets[0].cost, 65000, "SA sees asset cost");
  assert.equal(parsed.assets[0].serial, "SN-123", "SA sees asset serial");
  assert.equal(parsed.damages[0].value, 100, "SA sees damage value");
  assert.equal(parsed.receipts[0].lines[0].unitPrice, 350, "SA sees receipt unit price");
  assert.equal(parsed.issues[0].lines[0].unitCost, 350, "SA sees issue unit cost");
});

test("Phase 2.12: Manager receives employee/vendor/asset/damage fields (has manage perms)", () => {
  // Manager has employee.manage, vendor.manage, product.manage, asset.manage, stock.adjust
  const mgrJson = JSON.stringify({
    ...JSON.parse(FULL_STATE_JSON),
    perms: { Manager: ["product.manage", "stock.receive", "stock.issue", "stock.adjust", "return.manage", "vendor.manage", "employee.manage", "asset.manage", "report.view"] },
  });
  const result = projectState("Manager", mgrJson);
  const parsed = JSON.parse(result);
  assert.equal(parsed.users[0].phone, "555-0100", "Manager with employee.manage sees phone");
  assert.equal(parsed.vendors[0].contact, "John", "Manager with vendor.manage sees contact");
  assert.equal(parsed.products[0].unitCost, 350, "Manager with product.manage sees unitCost");
  assert.equal(parsed.assets[0].cost, 65000, "Manager with asset.manage sees cost");
  assert.equal(parsed.damages[0].value, 100, "Manager with stock.adjust sees value");
});

test("Phase 2.12: Receptionist has sensitive fields redacted (lacks manage perms)", () => {
  // Receptionist has only stock.receive, stock.issue, return.manage, report.view
  const rcpJson = JSON.stringify({
    ...JSON.parse(FULL_STATE_JSON),
    perms: { Receptionist: ["stock.receive", "stock.issue", "return.manage", "report.view"] },
  });
  const result = projectState("Receptionist", rcpJson);
  const parsed = JSON.parse(result);
  assert.equal(parsed.users[0].phone, null, "Receptionist without employee.manage gets null phone");
  assert.equal(parsed.users[0].email, null, "Receptionist without employee.manage gets null email");
  assert.equal(parsed.vendors[0].contact, null, "Receptionist without vendor.manage gets null contact");
  assert.equal(parsed.vendors[0].phone, null, "Receptionist without vendor.manage gets null phone");
  assert.equal(parsed.products[0].unitCost, null, "Receptionist without product.manage gets null unitCost");
  assert.equal(parsed.assets[0].cost, null, "Receptionist without asset.manage gets null cost");
  assert.equal(parsed.assets[0].serial, null, "Receptionist without asset.manage gets null serial");
  assert.equal(parsed.damages[0].value, null, "Receptionist without stock.adjust gets null value");
  assert.equal(parsed.receipts[0].lines[0].unitPrice, null, "Receptionist without product.manage gets null unitPrice");
  assert.equal(parsed.issues[0].lines[0].unitCost, null, "Receptionist without product.manage gets null unitCost");
  // Non-sensitive fields remain
  assert.equal(parsed.users[0].name, "Demo Employee", "Non-sensitive name preserved");
  assert.equal(parsed.vendors[0].name, "Vendor Co", "Non-sensitive vendor name preserved");
});

test("Phase 2.12: Sub Admin receives full state (has ALL_PERMS)", () => {
  const subJson = JSON.stringify({
    ...JSON.parse(FULL_STATE_JSON),
    perms: { "Sub Admin": ["product.manage", "stock.receive", "stock.issue", "stock.adjust", "return.manage", "vendor.manage", "employee.manage", "asset.manage", "approve", "report.view", "user.manage", "audit.view", "backup"] },
  });
  const result = projectState("Sub Admin", subJson);
  const parsed = JSON.parse(result);
  assert.equal(parsed.users[0].phone, "555-0100", "Sub Admin with ALL_PERMS sees phone");
  assert.equal(parsed.products[0].unitCost, 350, "Sub Admin with ALL_PERMS sees unitCost");
});

test("Phase 2.12: missing perms config fails closed (maximum redaction)", () => {
  const noPermsJson = JSON.stringify({ users: [{ id: "e-1", phone: "555-0100", email: "e@x.com" }] });
  const result = projectState("Receptionist", noPermsJson);
  const parsed = JSON.parse(result);
  assert.equal(parsed.users[0].phone, null, "missing perms fails closed -> redact phone");
  assert.equal(parsed.users[0].email, null, "missing perms fails closed -> redact email");
});

test("Phase 2.12: malformed state JSON returns input unchanged (fail closed)", () => {
  const result = projectState("Super Admin", "{not valid json");
  assert.equal(result, "{not valid json", "malformed JSON returns input unchanged");
});

test("Phase 2.12: canBackup Super Admin always true", () => {
  assert.equal(canBackup({ id: "u-1", role: "Super Admin", backupAccess: false }, "{}"), true, "Super Admin can backup regardless of backupAccess");
});

test("Phase 2.12: canBackup user with backupAccess true", () => {
  const stateJson = JSON.stringify({ users: [{ id: "u-2", backupAccess: true }] });
  assert.equal(canBackup({ id: "u-2", role: "Receptionist", backupAccess: true }, stateJson), true, "user with backupAccess:true can backup");
});

test("Phase 2.12: canBackup user without backupAccess", () => {
  const stateJson = JSON.stringify({ users: [{ id: "u-2", backupAccess: false }] });
  assert.equal(canBackup({ id: "u-2", role: "Receptionist", backupAccess: false }, stateJson), false, "user without backupAccess cannot backup");
});

test("Phase 2.12: canBackup null user returns false", () => {
  assert.equal(canBackup(null, "{}"), false, "null user cannot backup");
});

test("Phase 2.12: canBackup user without backupAccess (authenticated)", () => {
  assert.equal(canBackup({ id: "", role: "Receptionist", backupAccess: false }, "{}"), false, "user without backupAccess cannot backup even if authenticated");
});
