import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

// Phase 2.8 RUNTIME verification of app/api/db/route.ts — executed for real,
// with lib/db.ts + lib/auth.ts swapped for in-memory fakes.
//
// How: the route source is copied to a temp file inside the project (so TS
// import syntax resolves) and its three imports are rewritten to fakes that
// live in this test. The copied route is byte-for-byte the same code apart
// from the import specifiers, so ordering (guard BEFORE loadState/req.json)
// and response shapes are the route's own. The live DB is never opened:
// lib/db.ts is never imported, and the fake "sql" object is an in-memory stub.
//
// This is a ROUTE-LEVEL EXECUTION test (stronger than pure-logic
// transcription, weaker than an HTTP round-trip through the Next server).
// It is the route's own code that runs; only the import specifiers differ.

// Route-level runtime tests replace DB imports with in-memory fakes, so they
// must not inherit an ambient PostgreSQL target used by other test files.
const runtimePgEnv = {
  DATABASE_URL: process.env.DATABASE_URL,
  USE_POSTGRES: process.env.USE_POSTGRES,
};
delete process.env.DATABASE_URL;
process.env.USE_POSTGRES = "false";
after(() => {
  if (runtimePgEnv.DATABASE_URL === undefined) delete process.env.DATABASE_URL;
  else process.env.DATABASE_URL = runtimePgEnv.DATABASE_URL;
  if (runtimePgEnv.USE_POSTGRES === undefined) delete process.env.USE_POSTGRES;
  else process.env.USE_POSTGRES = runtimePgEnv.USE_POSTGRES;
});

const ROUTE_SRC = readFileSync(fileURLToPath(new URL("../app/api/db/route.ts", import.meta.url)), "utf8");

const tmpDir = path.join(fileURLToPath(new URL(".", import.meta.url)), ".db-route-runtime");
mkdirSync(tmpDir, { recursive: true });
const ROUTE_COPY = path.join(tmpDir, "route.ts");
const FAKE_DB = path.join(tmpDir, "fake-db.ts");
const FAKE_AUTH = path.join(tmpDir, "fake-auth.ts");
const FAKE_SETUP = path.join(tmpDir, "fake-setup.ts");
const FAKE_VALIDATE = path.join(tmpDir, "fake-validate.ts");
const FAKE_GUARD = path.join(tmpDir, "fake-request-guard.ts");
const FAKE_MONITORING_STORE = path.join(tmpDir, "fake-monitoring-store.ts");

// ── Fakes ──────────────────────────────────────────────────────────────────

type StoredUser = { id: string; name: string; role: string; active: boolean };

const stateJson: string | null = '{"users":[]}';
const stateVersion = 7;
const users: StoredUser[] = [
  { id: "u-1", name: "MD / Super Admin", role: "Super Admin", active: true },
  { id: "u-2", name: "Sub Admin (Demo)", role: "Sub Admin", active: true },
];

/** Which sensitive functions actually ran (ordering proof). */
const calls: string[] = [];

writeFileSync(FAKE_DB, `
export const sql = {
  prepare(q) {
    globalThis.__calls.push("sql.prepare:" + q);
    return { all: () => [{ id: "r1", some_col: "x" }], run: () => ({}) };
  },
  transaction(fn) {
    globalThis.__calls.push("sql.transaction");
    return { immediate: () => fn() };
  },
};
export async function loadState() {
  globalThis.__calls.push("loadState");
  const json = globalThis.__stateJson;
  return json === null ? null : { json, version: globalThis.__stateVersion };
}
export function saveState(json, expected, transform) {
  globalThis.__calls.push("saveState:" + String(expected));
  const currentVersion = Number(globalThis.__stateVersion ?? 0);
  const currentJson = globalThis.__stateJson;
  if (globalThis.__saveConflict === "stale-version") {
    // Mirror the real saveState: on a version conflict NOTHING is written and
    // the authoritative pre-existing row is returned from inside the tx.
    return { ok: false, state: currentJson, version: currentVersion || null };
  }
  if (globalThis.__saveConflict === "no-row") {
    return { ok: false, state: null, version: null };
  }
  if (expected !== "latest" && expected !== null && expected !== undefined && Number(expected) !== currentVersion) {
    return { ok: false, state: currentJson, version: currentVersion || null };
  }
  const base = currentVersion;
  const nextJson = typeof transform === "function" ? transform(currentJson) : json;
  if (expected === "latest" && nextJson === currentJson) return { ok: true, state: currentJson, version: base };
  globalThis.__stateJson = nextJson;
  globalThis.__stateVersion = base + 1;
  return { ok: true, state: nextJson, version: globalThis.__stateVersion };
}
export async function saveStateWithAttachmentMetadata(json, expected, metadata) {
  globalThis.__calls.push("saveStateWithAttachmentMetadata:" + String(expected));
  globalThis.__restoreMetadata = metadata;
  return saveState(json, expected);
}
export function readUsers() {
  globalThis.__calls.push("readUsers");
  return ${JSON.stringify(users)};
}
export function initializeAppState(seedJson) { globalThis.__calls.push("initializeAppState"); }
export async function clearAppState() { globalThis.__calls.push("pg.clearAppState"); }
export async function getTable() { globalThis.__calls.push("pg.getTable"); return []; }
export async function queryOne() { globalThis.__calls.push("pg.queryOne"); return null; }
export async function query() { globalThis.__calls.push("pg.query"); return { rows: [] }; }
export async function initializeSchema() { globalThis.__calls.push("pg.initializeSchema"); }
`);
writeFileSync(FAKE_AUTH, `
export async function sessionUser() {
  globalThis.__calls.push("sessionUser");
  return globalThis.__sessionUser ?? null;
}
export function setPassword(id, pw) { globalThis.__calls.push("setPassword"); }
export function assertPostgresRuntimeConfig() { /* pg-only test fake */ }
export function postgresModeEnabled() { return true; }

export function checkPasswordPolicy(pw) { return pw.length > 128 ? "too_long" : pw.length < 8 ? "too_short" : null; }
`);
writeFileSync(FAKE_VALIDATE, `
export function validateState(s) { globalThis.__calls.push("validateState"); return { ok: true }; }
`);
writeFileSync(FAKE_SETUP, `
export function stateHasActiveUsers(s: unknown) { return false; }
`);
// Phase 2.9: the route's request-guard import is redirected to a controllable
// fake so origin/content-type/body-limit behavior can be toggled per test.
// The REAL lib/request-guard.ts is exercised by tests/request-guard.test.ts.
// The fake mirrors lib/request-guard.ts's real API (REQUEST_BODY_LIMITS +
// readJsonBody + requestOriginIsTrusted) so the route's own calls, ordering
// and response shapes are exercised. The REAL helper is covered by
// tests/request-guard.test.ts.
writeFileSync(FAKE_GUARD, `
export const REQUEST_BODY_LIMITS = { authSmall: 8 * 1024, setup: 64 * 1024, save: 12 * 1024 * 1024 };
export function requestOriginIsTrusted(req) {
  globalThis.__calls.push("requestOriginIsTrusted");
  if (globalThis.__originTrusted === false) return false;
  const origin = req.headers.get("origin");
  if (origin === null) return true;
  if (origin === "null") return false; // literal Origin: null is never a concrete origin
  try { return origin === new URL(req.url).origin; } catch { return false; }
}
export function contentTypeIsJson(req) {
  globalThis.__calls.push("contentTypeIsJson");
  return globalThis.__contentTypeJson !== false;
}
export async function readBodyLimited(req, limit) {
  globalThis.__calls.push("readBodyLimited");
  if (globalThis.__bodyTooLarge === true) return { tooLarge: true, bytes: limit + 1 };
  // Read the actual request body so PUT save tests that send custom bodies
  // are not shadowed by the default __rawBody fixture. Fall back to __rawBody
  // only when the request carries no body (e.g. empty-body tests).
  let raw: Uint8Array;
  if (req.body) {
    const chunks: Uint8Array[] = [];
    // @ts-ignore — Request body is a ReadableStream<Uint8Array> in Node 18+
    for await (const chunk of req.body as any) chunks.push(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
    raw = Buffer.concat(chunks);
  } else {
    raw = globalThis.__rawBody ?? new Uint8Array(0);
  }
  return { tooLarge: false, bytes: raw };
}
export function safeJsonParse(text) {
  globalThis.__calls.push("safeJsonParse");
  try { return JSON.parse(text); } catch { return null; }
}
export async function readJsonBody(req, limit) {
  globalThis.__calls.push("readJsonBody");
  if (!requestOriginIsTrusted(req)) return { ok: false, status: 403, error: "Cross-origin request rejected." };
  if (!contentTypeIsJson(req)) return { ok: false, status: 400, error: "Content-Type must be application/json." };
  const raw = await readBodyLimited(req, limit);
  if (raw.tooLarge) return { ok: false, status: 413, error: "Request body too large." };
  if (raw.bytes.byteLength === 0) return { ok: false, status: 400, error: "Missing JSON body." };
  const parsed = safeJsonParse(new TextDecoder().decode(raw.bytes));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, status: 400, error: "Invalid JSON." };
  return { ok: true, body: parsed };
}
`);

// next/server cannot be resolved by bare Node from the temp dir; the route only
// uses NextResponse.json(data, {status}), which we reproduce exactly.
writeFileSync(path.join(tmpDir, "fake-next-server.ts"), `
export const NextResponse = {
  json(data, { status = 200, headers = {} } = {}) {
    return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });
  },
};
`);

// The real store would import db-runtime and open storage. The route's own
// transform call is exercised in stock-monitoring tests; this fake only keeps
// the runtime harness's in-memory state path isolated.
writeFileSync(FAKE_MONITORING_STORE, `
export function mergeMonitoringOnSave(incomingJson, serverJson) {
  globalThis.__calls.push("mergeMonitoringOnSave");
  return incomingJson;
}
`);

// The route's file-storage import is redirected to an in-memory fake: the
// backup/restore/diagnostics actions operate on it, so a successful round trip
// proves the route's mechanics (authorization, envelope validation, saveState)
// without touching the real storage or DB.
writeFileSync(path.join(tmpDir, "fake-file-storage.ts"), `
export const filePathFor = (storedName: string) => "/fake/uploads/" + storedName;
export async function getFile(fileId: string) {
  globalThis.__calls.push("fileStorage.getFile:" + fileId);
  return {
    file: { id: fileId, originalName: "f.png", storedName: fileId + ".png", mimeType: "image/png", size: 1, uploadedBy: "u-1", uploadedAt: "2026-01-01T00:00:00Z" },
    filePath: "/fake/uploads/" + fileId + ".png",
  };
}
export async function listFiles() { return []; }
export async function detectOrphanUploads() { return { orphanedMetadata: [], orphanedFiles: [] }; }
export async function stageBackupAttachments(files) {
  return { staged: [], skipped: [], conflicts: [], failed: [] };
}
export async function promoteStagedAttachments(report) { return report.staged; }
export async function compensatePromotedAttachments() { return { ok: true, failed: [] }; }
export async function restoreBackupAttachmentMetadata() {}
export function attachmentMetadataForRestore(promoted, skipped) {
  globalThis.__calls.push("fileStorage.attachmentMetadataForRestore");
  return [...promoted.map((item) => item.file), ...skipped];
}
export async function wipeAllUploadFiles() { globalThis.__calls.push("fileStorage.wipeAllUploadFiles"); return { deleted: [], failed: [] }; }
export async function discardStagedAttachments() {}
export async function deleteFile(fileId) { return true; }
`);
writeFileSync(path.join(tmpDir, "fake-fs-promises.ts"), `
export const readFile = async () => new Uint8Array(0);
export const access = async () => {};
export const writeFile = async () => {};
export const unlink = async () => {};
export const link = async () => {};
export const rm = async () => {};
export const mkdir = async () => {};
`);

// Rewrite the route's imports to the fakes; everything else stays identical.
const rewritten = ROUTE_SRC
  .replace('from "next/server"', 'from "./fake-next-server.ts"')
  .replace('from "../../../lib/db"', 'from "./fake-db.ts"')
  .replace('from "../../../lib/auth"', 'from "./fake-auth.ts"')
  .replace('from "../../../lib/validate-state"', 'from "./fake-validate.ts"')
  .replace('from "../../../lib/request-guard"', 'from "./fake-request-guard.ts"')
  .replace('from "../../../lib/stock-monitoring-store"', 'from "./fake-monitoring-store.ts"')
  .replace('from "../../../lib/stock-monitoring.ts"', 'from "../../lib/stock-monitoring.ts"')
  .replace('from "../../../lib/stock-monitoring"', 'from "../../lib/stock-monitoring.ts"')
  .replace('from "../../../lib/org-rules"', 'from "../../lib/org-rules.ts"')
  .replace('from "../../../lib/db-runtime"', 'from "./fake-db.ts"')
  .replace('from "../../../lib/setup"', 'from "./fake-setup.ts"')
  .replace('from "../../../lib/file-storage"', 'from "./fake-file-storage.ts"')
  .replaceAll('import("../../../lib/db-pg.ts")', 'import("./fake-db.ts")')
  .replaceAll('import("../../../lib/file-storage.ts")', 'import("./fake-file-storage.ts")')
  .replaceAll('import("../../../lib/file-storage")', 'import("./fake-file-storage.ts")')
  .replaceAll('import("node:fs/promises")', 'import("./fake-fs-promises.ts")');
assert.ok(!rewritten.includes('../../../lib/'), "all lib imports must be redirected");
writeFileSync(ROUTE_COPY, rewritten);

const g = globalThis as unknown as {
  __calls: string[];
  __sessionUser: unknown;
  __stateJson: string | null;
  __stateVersion: number;
  __originTrusted?: boolean;
  __contentTypeJson?: boolean;
  __bodyTooLarge?: boolean;
  __rawBody?: Uint8Array;
  __saveConflict?: "stale-version" | "no-row";
  __restoreMetadata?: unknown;
};
g.__calls = calls;
g.__sessionUser = null;
g.__stateJson = stateJson;
g.__stateVersion = stateVersion;
g.__originTrusted = true;
g.__contentTypeJson = true;
g.__bodyTooLarge = false;
g.__saveConflict = undefined;
g.__rawBody = new TextEncoder().encode('{"state":"{}","version":1}');

const route = (await import(pathToFileURL(ROUTE_COPY).href)) as {
  GET(req: Request): Promise<Response>;
  POST(req: Request): Promise<Response>;
  PUT(req: Request): Promise<Response>;
};

const SA = { id: "u-1", name: "MD / Super Admin", role: "Super Admin", active: true };
const SUB = { id: "u-2", name: "Sub Admin (Demo)", role: "Sub Admin", active: true };

function as(user: unknown) {
  g.__sessionUser = user;
}

const req = (url: string, init?: RequestInit) => new Request(url, init);

// ── A. Full-state read ─────────────────────────────────────────────────────

test("RUNTIME: anonymous GET /api/db -> 401 and loadState NEVER runs", async () => {
  calls.length = 0;
  as(null);
  const res = await route.GET(req("https://app.test/api/db"));
  assert.equal(res.status, 401);
  assert.deepEqual(await res.json(), { error: "Sign in required." });
  assert.ok(!calls.includes("loadState"), "loadState must not run for anonymous: " + calls.join(","));
  assert.ok(calls.includes("sessionUser"), "sessionUser must run");
});

test("RUNTIME: authenticated any-role GET /api/db -> 200 with {state,version}", async () => {
  g.__stateJson = stateJson;
  g.__stateVersion = 7;
  for (const u of [SA, SUB]) {
    calls.length = 0;
    as(u);
    g.__stateJson = stateJson;
    g.__stateVersion = 7;
    const res = await route.GET(req("https://app.test/api/db"));
    assert.equal(res.status, 200, `${u.role} must read`);
    const body = await res.json() as { state: string; version: number };
    const parsed = JSON.parse(body.state) as Record<string, unknown>;
    assert.deepEqual(parsed.users, []);
    assert.equal(Array.isArray(parsed.stockMonitoring), true);
    assert.equal(Array.isArray(parsed.stockNotifications), true);
    assert.equal(body.version, 7, "GET must return the persisted version without writing");
    assert.ok(calls.includes("loadState"), "loadState runs only after the guard passes");
    assert.ok(!calls.some((c) => String(c).startsWith("saveState:")), "GET is read-only");
  }
});

test("RUNTIME: GET never writes state, even from a cross-site navigation", async () => {
  const stale = JSON.stringify({ marker: "reader-snapshot", users: [] });
  as(SA);
  const hostileRequests = [
    req("https://app.test/api/db", { headers: { "sec-fetch-site": "cross-site" } }),
    req("https://app.test/api/db", { headers: { origin: "https://evil.example" } }),
    req("https://app.test/api/db"),
  ];
  for (const request of hostileRequests) {
    calls.length = 0;
    g.__stateJson = stale;
    g.__stateVersion = 10;
    const res = await route.GET(request);
    assert.equal(res.status, 200);
    const body = await res.json() as { state: string; version: number };
    assert.equal(body.version, 10, "GET must not advance the committed version");
    assert.equal(g.__stateVersion, 10);
    assert.equal(g.__stateJson, stale, "GET must not mutate persisted state");
    assert.equal(JSON.parse(body.state).marker, "reader-snapshot");
    assert.ok(
      !calls.some((c) => String(c).startsWith("saveState:")),
      "GET must not call saveState: " + calls.join(","),
    );
  }
});

test("RUNTIME: Super Admin GET /api/db receives full unredacted state with sensitive fields", async () => {
  calls.length = 0;
  as(SA);
  g.__stateJson = JSON.stringify({
    users: [{ id: "e-1", name: "Demo Employee", phone: "555-0100", email: "e@x.com", photo: "img.png", leftDate: "", clearanceNote: "", active: true, role: "Receptionist", employeeId: "", backupAccess: false, createdBy: "System", createdAt: "2026-01-01" }],
    vendors: [{ id: "v-1", name: "Vendor Co", contact: "John", phone: "555-0200", email: "v@x.com", address: "123 Main St", notes: "", status: "Active" }],
    products: [{ id: "p-1", code: "ST-001", name: "Paper", unitCost: 350, status: "Active" }],
    assets: [{ id: "a-1", tag: "TAG-001", name: "Laptop", serial: "SN-123", cost: 65000, status: "Active" }],
    damages: [{ id: "d-1", productId: "p-1", qty: 1, kind: "Damage", source: "Stock", employeeId: "", reference: "", reason: "", by: "", value: 100, createdAt: "" }],
    receipts: [{ id: "r-1", no: "GRN-001", lines: [{ productId: "p-1", qty: 1, unitPrice: 350 }] }],
    issues: [{ id: "i-1", no: "ISS-001", lines: [{ productId: "p-1", qty: 1, unitCost: 350 }] }],
    perms: { "Super Admin": ["product.manage", "stock.receive", "stock.issue", "stock.adjust", "return.manage", "vendor.manage", "employee.manage", "asset.manage", "approve", "report.view", "user.manage", "audit.view", "backup"] },
    settings: {},
    counters: {},
    approvals: [],
    audit: [],
    ledger: [],
    companies: [],
    departments: [],
    adjustments: [],
    returns: [],
    return_allocs: [],
    return_lines: [],
    asset_history: [],
  });
  const res = await route.GET(req("https://app.test/api/db"));
  assert.equal(res.status, 200);
  const body = await res.json();
  const state = JSON.parse(body.state);
  assert.equal(state.users[0].phone, "555-0100", "SA sees employee phone");
  assert.equal(state.vendors[0].contact, "John", "SA sees vendor contact");
  assert.equal(state.products[0].unitCost, 350, "SA sees product cost");
  assert.equal(state.assets[0].cost, 65000, "SA sees asset cost");
  assert.equal(state.assets[0].serial, "SN-123", "SA sees asset serial");
  assert.equal(state.damages[0].value, 100, "SA sees damage value");
  assert.equal(state.receipts[0].lines[0].unitPrice, 350, "SA sees receipt unit price");
  assert.equal(state.issues[0].lines[0].unitCost, 350, "SA sees issue unit cost");
});

test("RUNTIME: Receptionist GET /api/db receives redacted sensitive fields", async () => {
  calls.length = 0;
  as(SUB); // SUB is Sub Admin, but we set perms to Receptionist-level in state
  g.__stateJson = JSON.stringify({
    users: [{ id: "e-1", name: "Demo Employee", phone: "555-0100", email: "e@x.com", photo: "img.png", leftDate: "", clearanceNote: "", active: true, role: "Receptionist", employeeId: "", backupAccess: false, createdBy: "System", createdAt: "2026-01-01" }],
    vendors: [{ id: "v-1", name: "Vendor Co", contact: "John", phone: "555-0200", email: "v@x.com", address: "123 Main St", notes: "", status: "Active" }],
    products: [{ id: "p-1", code: "ST-001", name: "Paper", unitCost: 350, status: "Active" }],
    assets: [{ id: "a-1", tag: "TAG-001", name: "Laptop", serial: "SN-123", cost: 65000, status: "Active" }],
    damages: [{ id: "d-1", productId: "p-1", qty: 1, kind: "Damage", source: "Stock", employeeId: "", reference: "", reason: "", by: "", value: 100, createdAt: "" }],
    receipts: [{ id: "r-1", no: "GRN-001", lines: [{ productId: "p-1", qty: 1, unitPrice: 350 }] }],
    issues: [{ id: "i-1", no: "ISS-001", lines: [{ productId: "p-1", qty: 1, unitCost: 350 }] }],
    perms: { Receptionist: ["stock.receive", "stock.issue", "return.manage", "report.view"] },
    settings: {},
    counters: {},
    approvals: [],
    audit: [],
    ledger: [],
    companies: [],
    departments: [],
    adjustments: [],
    returns: [],
    return_allocs: [],
    return_lines: [],
    asset_history: [],
  });
  const res = await route.GET(req("https://app.test/api/db"));
  assert.equal(res.status, 200);
  const body = await res.json();
  const state = JSON.parse(body.state);
  assert.equal(state.users[0].phone, null, "Receptionist without employee.manage gets null phone");
  assert.equal(state.users[0].email, null, "Receptionist without employee.manage gets null email");
  assert.equal(state.vendors[0].contact, null, "Receptionist without vendor.manage gets null contact");
  assert.equal(state.products[0].unitCost, null, "Receptionist without product.manage gets null unitCost");
  assert.equal(state.assets[0].cost, null, "Receptionist without asset.manage gets null cost");
  assert.equal(state.assets[0].serial, null, "Receptionist without asset.manage gets null serial");
  assert.equal(state.damages[0].value, null, "Receptionist without stock.adjust gets null value");
  assert.equal(state.receipts[0].lines[0].unitPrice, null, "Receptionist without product.manage gets null unitPrice");
  assert.equal(state.issues[0].lines[0].unitCost, null, "Receptionist without product.manage gets null unitCost");
  assert.equal(state.users[0].name, "Demo Employee", "Non-sensitive name preserved");
});

test("RUNTIME: Manager GET /api/db receives employee/vendor/asset/damage fields", async () => {
  calls.length = 0;
  as(SA); // Role from session is Super Admin, but perms in state are Manager-level
  g.__stateJson = JSON.stringify({
    users: [{ id: "e-1", name: "Demo Employee", phone: "555-0100", email: "e@x.com", photo: "img.png", leftDate: "", clearanceNote: "", active: true, role: "Manager", employeeId: "", backupAccess: false, createdBy: "System", createdAt: "2026-01-01" }],
    vendors: [{ id: "v-1", name: "Vendor Co", contact: "John", phone: "555-0200", email: "v@x.com", address: "123 Main St", notes: "", status: "Active" }],
    products: [{ id: "p-1", code: "ST-001", name: "Paper", unitCost: 350, status: "Active" }],
    assets: [{ id: "a-1", tag: "TAG-001", name: "Laptop", serial: "SN-123", cost: 65000, status: "Active" }],
    damages: [{ id: "d-1", productId: "p-1", qty: 1, kind: "Damage", source: "Stock", employeeId: "", reference: "", reason: "", by: "", value: 100, createdAt: "" }],
    receipts: [{ id: "r-1", no: "GRN-001", lines: [{ productId: "p-1", qty: 1, unitPrice: 350 }] }],
    issues: [{ id: "i-1", no: "ISS-001", lines: [{ productId: "p-1", qty: 1, unitCost: 350 }] }],
    perms: { Manager: ["product.manage", "stock.receive", "stock.issue", "stock.adjust", "return.manage", "vendor.manage", "employee.manage", "asset.manage", "report.view"] },
    settings: {},
    counters: {},
    approvals: [],
    audit: [],
    ledger: [],
    companies: [],
    departments: [],
    adjustments: [],
    returns: [],
    return_allocs: [],
    return_lines: [],
    asset_history: [],
  });
  const res = await route.GET(req("https://app.test/api/db"));
  assert.equal(res.status, 200);
  const body = await res.json();
  const state = JSON.parse(body.state);
  assert.equal(state.users[0].phone, "555-0100", "Manager with employee.manage sees phone");
  assert.equal(state.vendors[0].contact, "John", "Manager with vendor.manage sees contact");
  assert.equal(state.products[0].unitCost, 350, "Manager with product.manage sees unitCost");
  assert.equal(state.assets[0].cost, 65000, "Manager with asset.manage sees cost");
  assert.equal(state.damages[0].value, 100, "Manager with stock.adjust sees value");
});

test("RUNTIME: malformed state JSON returns 500, never original unredacted state", async () => {
  calls.length = 0;
  as(SA);
  g.__stateJson = "{not valid json";
  const res = await route.GET(req("https://app.test/api/db"));
  assert.equal(res.status, 500, "malformed state must return 500, not original data");
  const body = await res.json();
  assert.ok(body.error, "500 response must include error message");
  assert.notEqual(body.state, "{not valid json", "original malformed state must never be returned");
});

test("RUNTIME: GET /api/db?action=backup with Super Admin returns complete unredacted state", async () => {
  calls.length = 0;
  as(SA);
  g.__stateJson = JSON.stringify({
    users: [{ id: "u-1", name: "Admin", role: "Super Admin", active: true, backupAccess: true }],
    products: [{ id: "p-1", code: "ST-001", name: "Paper", unitCost: 350, status: "Active" }],
    settings: {},
    counters: {},
    approvals: [],
    audit: [],
    ledger: [],
    companies: [],
    departments: [],
    employees: [],
    vendors: [],
    receipts: [],
    issues: [],
    returns: [],
    adjustments: [],
    damages: [],
    assets: [],
    return_allocs: [],
    return_lines: [],
    asset_history: [],
  });
  const res = await route.GET(req("https://app.test/api/db?action=backup"));
  assert.equal(res.status, 200);
  assert.ok(res.headers.get("content-type")?.includes("application/json"), "backup response must be JSON");
  assert.ok(res.headers.get("content-disposition")?.includes("attachment"), "backup response must be attachment");
  assert.ok(res.headers.get("content-disposition")?.includes(".json"), "backup filename must end in .json");
  const body = await res.json();
  assert.equal(body.users[0].name, "Admin", "backup returns complete server state");
  assert.equal(body.products[0].unitCost, 350, "backup includes financial fields");
});

test("RUNTIME: GET /api/db?action=backup with user without backupAccess returns 403", async () => {
  calls.length = 0;
  as(SUB);
  g.__stateJson = JSON.stringify({
    users: [{ id: "u-2", name: "Sub Admin", role: "Sub Admin", active: true, backupAccess: false }],
    products: [],
    settings: {},
    counters: {},
    approvals: [],
    audit: [],
    ledger: [],
    companies: [],
    departments: [],
    employees: [],
    vendors: [],
    receipts: [],
    issues: [],
    return_allocs: [],
    return_lines: [],
    asset_history: [],
  });
  const res = await route.GET(req("https://app.test/api/db?action=backup"));
  assert.equal(res.status, 403, "user without backupAccess must get 403");
});

test("RUNTIME: GET /api/db?action=backup with unauthenticated user returns 401", async () => {
  calls.length = 0;
  as(null);
  const res = await route.GET(req("https://app.test/api/db?action=backup"));
  assert.equal(res.status, 401, "unauthenticated backup request must get 401");
});

test("RUNTIME: malformed state on backup endpoint returns 500, not original state", async () => {
  calls.length = 0;
  as(SA);
  g.__stateJson = "{not valid json";
  const res = await route.GET(req("https://app.test/api/db?action=backup"));
  assert.equal(res.status, 500, "malformed state on backup must return 500");
});

test("RUNTIME: authenticated GET /api/db?action=session stays public with minimal shape", async () => {
  calls.length = 0;
  as(null);
  g.__stateJson = null;
  const res = await route.GET(req("https://app.test/api/db?action=session"));
  assert.equal(res.status, 200);
  const body = await res.json() as { user: unknown; setupNeeded: boolean };
  assert.equal(body.user, null);
  assert.equal(typeof body.setupNeeded, "boolean");
});

test("RUNTIME: GET /api/db?action=users no longer enumerates accounts", async () => {
  calls.length = 0;
  as(SA);
  const res = await route.GET(req("https://app.test/api/db?action=users"));
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "Not found." });
  assert.ok(!calls.some((c) => c.startsWith("sql.prepare")), "enumeration endpoint must not read user rows");
});

// ── B. Table read ──────────────────────────────────────────────────────────

test("RUNTIME: anonymous GET action=table -> 401 (no SQL touched)", async () => {
  calls.length = 0;
  as(null);
  const res = await route.GET(req("https://app.test/api/db?action=table&table=companies"));
  assert.equal(res.status, 401);
  assert.ok(!calls.some((c) => c.startsWith("sql.prepare")), "no SQL for anonymous");
});

test("RUNTIME: non-Super-Admin GET action=table -> 403 BEFORE table param/whitelist/SQL", async () => {
  calls.length = 0;
  as(SUB);
  const res = await route.GET(req("https://app.test/api/db?action=table&table=companies"));
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: "Only the Super Admin can read raw tables." });
  assert.ok(!calls.some((c) => c.startsWith("sql.prepare")), "no SQL for non-SA");
  // Role gate fires before the param is even read: a missing table param still 403s, not 400s.
  const res2 = await route.GET(req("https://app.test/api/db?action=table"));
  assert.equal(res2.status, 403, "missing table param must still be 403 for non-SA (fail closed, no oracle)");
});

test("RUNTIME: Super Admin GET action=table -> 200 with rows; non-whitelisted table -> 403", async () => {
  as(SA);
  const ok = await route.GET(req("https://app.test/api/db?action=table&table=companies"));
  assert.equal(ok.status, 200);
  const body = (await ok.json()) as { rows: unknown[] };
  assert.ok(Array.isArray(body.rows));
  const bad = await route.GET(req("https://app.test/api/db?action=table&table=credentials"));
  assert.equal(bad.status, 403);
  const missing = await route.GET(req("https://app.test/api/db?action=table"));
  assert.equal(missing.status, 400);
  const inject = await route.GET(req("https://app.test/api/db?action=table&table=app_state%3B%20DROP%20TABLE%20credentials--"));
  assert.equal(inject.status, 403, "SQL injection via table param is rejected by the whitelist");
});

// ── C. Phase 2.7 write guard regression (must still hold) ──────────────────

test("RUNTIME: anonymous POST action=save -> 401, body never parsed, no write", async () => {
  calls.length = 0;
  as(null);
  const res = await route.POST(req("https://app.test/api/db?action=save", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ state: "{}", version: 1 }),
  }));
  assert.equal(res.status, 401);
  assert.ok(!calls.some((c) => String(c).startsWith("saveState")));
  assert.ok(!calls.includes("validateState"));
  // Phase 2.9: the 401 guard fires before the origin/content-type/body work.
  assert.ok(!calls.includes("readJsonBody"), "body work must not run for an unauthenticated save");
  assert.ok(!calls.includes("requestOriginIsTrusted"), "origin gate must not run for an unauthenticated save");
});

test("RUNTIME: non-SA PUT action=save -> 200 when changes are authorized", async () => {
  calls.length = 0;
  as({ id: "u-3", name: "Manager", role: "Manager", active: true });
  g.__stateVersion = 7;
  g.__stateJson = JSON.stringify({
    users: [{ id: "u-3", name: "Manager", role: "Manager", active: true, backupAccess: false }],
    perms: { Manager: ["stock.receive"] },
    products: [{ id: "p-1", code: "ST-001", name: "Paper", unitCost: 350, status: "Active" }],
    receipts: [],
    ledger: [],
    vendors: [{ id: "v-1", name: "Vendor Co", contact: "", phone: "", email: "", address: "", notes: "", status: "Active" }],
    companies: [],
    departments: [],
    employees: [],
    adjustments: [],
    damages: [],
    assets: [],
    approvals: [],
    audit: [],
    counters: {},
    settings: {},
  });
  const clientState = JSON.parse(g.__stateJson);
  clientState.receipts = [{ id: "r-1", no: "GRN-001", date: "2026-01-15", vendorId: "v-1", invoiceNo: "INV-001", challanNo: "CH-001", receivedBy: "u-3", destination: "Main Store", notes: "", status: "Received", createdBy: "Manager", lines: [{ productId: "p-1", qty: 10, unitPrice: 350 }] }];
  clientState.products = [{ id: "p-1", code: "ST-001", name: "Paper", unitCost: 350, status: "Active" }];
  clientState.ledger = [{ id: "l-1", at: "2026-01-15", date: "2026-01-15", productId: "p-1", type: "Receive", qty: 10, ref: "GRN-001", party: "Vendor Co", by: "u-3", note: "Challan CH-001 / Invoice INV-001" }];
  clientState.counters = { GRN: 1 };

  const res = await route.PUT(req("https://app.test/api/db?action=save", {
    method: "PUT",
    headers: { "content-type": "application/json", origin: "https://app.test" },
    body: JSON.stringify({ state: JSON.stringify(clientState), version: 7 }),
  }));
  const body = await res.json();
  assert.equal(res.status, 200, `Manager save should succeed: ${JSON.stringify(body)}`);
  assert.equal(body.ok, true);
  assert.ok(calls.some((c) => String(c).startsWith("saveState")), "saveState should be called");
  assert.ok(g.__stateJson.includes("GRN-001"), "receipt number should be in saved state");
});

test("RUNTIME: approval rule blocks a Manager from finalizing a new adjustment", async () => {
  calls.length = 0;
  as({ id: "u-3", name: "Manager", role: "Manager", active: true });
  g.__stateVersion = 7;
  g.__stateJson = JSON.stringify({
    users: [{ id: "u-3", name: "Manager", role: "Manager", active: true, backupAccess: false }],
    perms: { Manager: ["product.manage", "stock.adjust"] },
    products: [{ id: "p-1", code: "ST-001", name: "Paper", unitCost: 350, status: "Active" }],
    receipts: [], issues: [], returns: [], adjustments: [], damages: [], assets: [],
    ledger: [], approvals: [], audit: [], counters: {},
    settings: { approvals: { receipt: false, issue: true, adjustment: true, vendorReturn: true, userDeactivate: true } },
  });
  const clientState = JSON.parse(g.__stateJson);
  clientState.adjustments = [{ id: "ad-1", no: "ADJ-001", date: "2026-01-15", productId: "p-1", kind: "Decrease", qty: 2, reason: "damaged", by: "Manager", status: "Applied" }];
  clientState.ledger = [{ id: "l-1", at: "2026-01-15", date: "2026-01-15", productId: "p-1", type: "Adjustment", qty: -2, ref: "ADJ-001", party: "", by: "u-3", note: "damaged" }];
  clientState.approvals = [{ id: "ap-1", kind: "adjustment", refId: "ad-1", title: "Decrease ADJ-001", detail: "2 Paper", requestedBy: "u-3", requestedByName: "Manager", requestedAt: "2026-01-15", status: "Pending", decidedBy: "", decidedAt: "", comment: "" }];

  const res = await route.PUT(req("https://app.test/api/db?action=save", {
    method: "PUT",
    headers: { "content-type": "application/json", origin: "https://app.test" },
    body: JSON.stringify({ state: JSON.stringify(clientState), version: 7 }),
  }));
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const saved = JSON.parse(g.__stateJson);
  assert.equal(saved.adjustments[0].status, "Pending Approval", "a non-approver cannot finalize an approval-gated adjustment");
  assert.deepEqual(saved.ledger, [], "the client cannot attach a finalizing ledger entry to a gated document");
  assert.equal(saved.approvals.length, 1, "the manager's own pending approval request must survive the merge");
  assert.equal(saved.approvals[0].requestedBy, "u-3");
});

test("RUNTIME: an approver can finalize an adjustment when the rule is enabled", async () => {
  calls.length = 0;
  as({ id: "u-2", name: "Sub Admin", role: "Sub Admin", active: true });
  g.__stateVersion = 7;
  g.__stateJson = JSON.stringify({
    users: [{ id: "u-2", name: "Sub Admin", role: "Sub Admin", active: true, backupAccess: false }],
    perms: { "Sub Admin": ["product.manage", "stock.adjust", "approve"] },
    products: [{ id: "p-1", code: "ST-001", name: "Paper", unitCost: 350, status: "Active" }],
    receipts: [], issues: [], returns: [], adjustments: [], damages: [], assets: [],
    ledger: [], approvals: [], audit: [], counters: {},
    settings: { approvals: { receipt: false, issue: true, adjustment: true, vendorReturn: true, userDeactivate: true } },
  });
  const clientState = JSON.parse(g.__stateJson);
  clientState.adjustments = [{ id: "ad-1", no: "ADJ-001", date: "2026-01-15", productId: "p-1", kind: "Decrease", qty: 2, reason: "damaged", by: "Manager", status: "Applied" }];
  clientState.ledger = [{ id: "l-1", at: "2026-01-15", date: "2026-01-15", productId: "p-1", type: "Adjustment", qty: -2, ref: "ADJ-001", party: "", by: "u-2", note: "damaged" }];

  const res = await route.PUT(req("https://app.test/api/db?action=save", {
    method: "PUT",
    headers: { "content-type": "application/json", origin: "https://app.test" },
    body: JSON.stringify({ state: JSON.stringify(clientState), version: 7 }),
  }));
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const saved = JSON.parse(g.__stateJson);
  assert.equal(saved.adjustments[0].status, "Applied", "an approver can finalize a gated adjustment");
  assert.equal(saved.ledger.length, 1, "an approver's ledger entry is preserved");
});

test("RUNTIME: a non-approver can finalize an adjustment when the rule is disabled", async () => {
  calls.length = 0;
  as({ id: "u-3", name: "Manager", role: "Manager", active: true });
  g.__stateVersion = 7;
  g.__stateJson = JSON.stringify({
    users: [{ id: "u-3", name: "Manager", role: "Manager", active: true, backupAccess: false }],
    perms: { Manager: ["product.manage", "stock.adjust"] },
    products: [{ id: "p-1", code: "ST-001", name: "Paper", unitCost: 350, status: "Active" }],
    receipts: [], issues: [], returns: [], adjustments: [], damages: [], assets: [],
    ledger: [], approvals: [], audit: [], counters: {},
    settings: { approvals: { receipt: false, issue: true, adjustment: false, vendorReturn: true, userDeactivate: true } },
  });
  const clientState = JSON.parse(g.__stateJson);
  clientState.adjustments = [{ id: "ad-2", no: "ADJ-002", date: "2026-01-15", productId: "p-1", kind: "Decrease", qty: 1, reason: "damaged", by: "Manager", status: "Applied" }];
  clientState.ledger = [{ id: "l-2", at: "2026-01-15", date: "2026-01-15", productId: "p-1", type: "Adjustment", qty: -1, ref: "ADJ-002", party: "", by: "u-3", note: "damaged" }];

  const res = await route.PUT(req("https://app.test/api/db?action=save", {
    method: "PUT",
    headers: { "content-type": "application/json", origin: "https://app.test" },
    body: JSON.stringify({ state: JSON.stringify(clientState), version: 7 }),
  }));
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const saved = JSON.parse(g.__stateJson);
  assert.equal(saved.adjustments[0].status, "Applied", "the approval rule is authoritative; disabled means no gate");
  assert.equal(saved.ledger.length, 1, "a permitted adjustment keeps its ledger entry");
});

test("RUNTIME: non-SA PUT action=save -> 403 when no permissions", async () => {
  calls.length = 0;
  as({ id: "u-4", name: "Receptionist", role: "Receptionist", active: true });
  g.__stateVersion = 7;
  g.__stateJson = JSON.stringify({
    users: [{ id: "u-4", name: "Receptionist", role: "Receptionist", active: true, backupAccess: false }],
    perms: { Receptionist: ["stock.receive", "stock.issue", "return.manage", "report.view"] },
    products: [{ id: "p-1", code: "ST-001", name: "Paper", unitCost: 350, status: "Active" }],
    receipts: [],
    ledger: [],
    vendors: [],
    companies: [],
    departments: [],
    employees: [],
    adjustments: [],
    damages: [],
    assets: [],
    approvals: [],
    audit: [],
    counters: {},
    settings: {},
  });
  // Receptionist tries to modify products.unitCost (no product.manage) - should be stripped
  const clientState = JSON.parse(g.__stateJson);
  clientState.products[0].unitCost = 999999;

  const res = await route.PUT(req("https://app.test/api/db?action=save", {
    method: "PUT",
    headers: { "content-type": "application/json", origin: "https://app.test" },
    body: JSON.stringify({ state: JSON.stringify(clientState), version: 7 }),
  }));
  const body = await res.json();
  assert.equal(res.status, 200, `Receptionist save should succeed (unauthorized changes stripped): ${JSON.stringify(body)}`);
  assert.equal(body.ok, true);
  const savedJson = JSON.parse(g.__stateJson);
  assert.equal(savedJson.products[0].unitCost, 350, "unauthorized product cost change should be stripped");
});

// ── E. Phase 2.9 — origin / content-type / body-limit / JSON guards ────────

test("RUNTIME: Phase 2.9 — save with an untrusted Origin -> 403 before any body work", async () => {
  calls.length = 0;
  as(SA);
  g.__originTrusted = false;
  const res = await route.POST(req("https://app.test/api/db?action=save", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://evil.example" },
    body: JSON.stringify({ state: "{}", version: 1 }),
  }));
  g.__originTrusted = true;
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: "Cross-origin request rejected." });
  assert.ok(!calls.includes("readBodyLimited"), "body must not be read when the origin is rejected");
  assert.ok(!calls.some((c) => String(c).startsWith("saveState")));
});

test("RUNTIME: Phase 2.9 — literal Origin: null is rejected like any other non-matching origin", async () => {
  calls.length = 0;
  as(SA);
  const res = await route.POST(req("https://app.test/api/db?action=save", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "null" },
    body: JSON.stringify({ state: "{}", version: 1 }),
  }));
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: "Cross-origin request rejected." });
  assert.ok(!calls.includes("readBodyLimited"), "body must not be read for Origin: null");
});

test("RUNTIME: Phase 2.9 — same-origin HTTPS save succeeds end to end", async () => {
  calls.length = 0;
  as(SA);
  g.__stateVersion = 7;
  const res = await route.POST(req("https://app.test/api/db?action=save", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://app.test" },
    body: JSON.stringify({ state: "{}", version: 7 }),
  }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, version: 8 });
  assert.ok(calls.includes("readJsonBody"), "the shared guard ran");
});

test("RUNTIME: Phase 2.9 — cross-origin save is rejected", async () => {
  calls.length = 0;
  as(SA);
  const res = await route.POST(req("https://app.test/api/db?action=save", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://evil.example" },
    body: JSON.stringify({ state: "{}", version: 1 }),
  }));
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: "Cross-origin request rejected." });
  assert.ok(!calls.some((c) => String(c).startsWith("saveState")), "no write for cross-origin");
});

test("RUNTIME: Phase 2.9 — save with a non-JSON Content-Type -> 400", async () => {
  calls.length = 0;
  as(SA);
  g.__contentTypeJson = false;
  const res = await route.POST(req("https://app.test/api/db?action=save", {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: "not json",
  }));
  g.__contentTypeJson = true;
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "Content-Type must be application/json." });
  assert.ok(!calls.includes("readBodyLimited"), "body must not be read when content-type is rejected");
  assert.ok(!calls.some((c) => String(c).startsWith("saveState")), "no write when content-type is rejected");
});

test("RUNTIME: Phase 2.9 — oversized save body -> 413, no write", async () => {
  calls.length = 0;
  as(SA);
  g.__bodyTooLarge = true;
  const res = await route.POST(req("https://app.test/api/db?action=save", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "x".repeat(1024 * 1024),
  }));
  g.__bodyTooLarge = false;
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { error: "Request body too large." });
  assert.ok(!calls.includes("safeJsonParse"));
  assert.ok(!calls.some((c) => String(c).startsWith("saveState")));
});

test("RUNTIME: Phase 2.9 — a legitimate moderately large state save reaches validation and saves", async () => {
  calls.length = 0;
  as(SA);
  g.__stateVersion = 7;
  // ~40 KB of state text: under the 12 MB save transport cap, well over the
  // 8 KB auth cap — proves save uses the larger, dedicated limit.
  const pad = "x".repeat(40 * 1024);
  const stateText = JSON.stringify({ note: pad });
  g.__rawBody = new TextEncoder().encode(JSON.stringify({ state: stateText, version: 7 }));
  const res = await route.POST(req("https://app.test/api/db?action=save", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://app.test" },
    body: JSON.stringify({ state: stateText, version: 7 }),
  }));
  g.__rawBody = new TextEncoder().encode('{"state":"{}","version":1}');
  assert.equal(res.status, 200, "a legitimate large state must not be rejected by the transport cap");
  assert.deepEqual(await res.json(), { ok: true, version: 8 });
  assert.ok(calls.includes("validateState"), "the state reached validation");
  assert.ok(calls.some((c) => String(c).startsWith("saveState")), "the state was saved");
});

test("RUNTIME: Phase 2.9 — empty body -> 400 Missing JSON body", async () => {
  calls.length = 0;
  as(SA);
  g.__rawBody = new Uint8Array(0);
  const res = await route.POST(req("https://app.test/api/db?action=save", {
    method: "POST",
    headers: { "content-type": "application/json" },
  }));
  g.__rawBody = new TextEncoder().encode('{"state":"{}","version":1}');
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "Missing JSON body." });
});

test("RUNTIME: Phase 2.9 — malformed JSON body -> 400 Invalid JSON, no 500", async () => {
  calls.length = 0;
  as(SA);
  g.__rawBody = new TextEncoder().encode("{not json");
  const res = await route.POST(req("https://app.test/api/db?action=save", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{not json",
  }));
  g.__rawBody = new TextEncoder().encode('{"state":"{}","version":1}');
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: "Invalid JSON." });
});

test("RUNTIME: Phase 2.9 — clear with untrusted Origin -> 403 before session/DB work", async () => {
  calls.length = 0;
  as(SA);
  g.__originTrusted = false;
  const res = await route.PUT(req("https://app.test/api/db?action=clear", {
    method: "PUT",
    headers: { origin: "https://evil.example" },
    body: "{}",
  }));
  g.__originTrusted = true;
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: "Cross-origin request rejected." });
  assert.ok(!calls.some((c) => c.startsWith("pg.clearAppState")), "no DB clear when origin rejected");
});

test("RUNTIME: Phase 2.9 — clear is bodyless: no content-type/body work, authorization first", async () => {
  calls.length = 0;
  as(SA);
  const res = await route.PUT(req("https://app.test/api/db?action=clear", { method: "PUT" }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, message: "All data cleared." });
  // Bodyless: no content-type/body guard chain ran; only auth + origin + clear.
  assert.ok(!calls.includes("readJsonBody"), "clear must not read a body");
  assert.ok(!calls.includes("contentTypeIsJson"), "clear must not require a JSON content type");
  assert.ok(calls.includes("sessionUser"), "authorization ran");
  assert.ok(calls.includes("requestOriginIsTrusted"), "clear must still origin-check");
  assert.ok(calls.some((c) => c.startsWith("pg.clearAppState")), "clear DB ran");
  assert.ok(calls.includes("fileStorage.wipeAllUploadFiles"), "upload wipe must run after DB clear");
});

test("RUNTIME: Phase 2.9 — anonymous PUT action=clear -> 403 before any body/DB work", async () => {
  calls.length = 0;
  as(null);
  const res = await route.PUT(req("https://app.test/api/db?action=clear", { method: "PUT" }));
  assert.equal(res.status, 403);
  assert.ok(!calls.some((c) => c.startsWith("pg.clearAppState")), "no DB clear for anonymous clear");
});

test("RUNTIME: Phase 2.9 — password action with untrusted Origin -> 403", async () => {
  calls.length = 0;
  as(SA);
  g.__originTrusted = false;
  const res = await route.POST(req("https://app.test/api/db?action=password", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://evil.example" },
    body: JSON.stringify({ userId: "u-1", password: "new-password-123" }),
  }));
  g.__originTrusted = true;
  assert.equal(res.status, 403);
  assert.ok(!calls.includes("setPassword"), "setPassword must not run when origin rejected");
});

test("RUNTIME: Phase 2.9 — password authorization runs before any body work", async () => {
  calls.length = 0;
  as(SUB);
  const res = await route.POST(req("https://app.test/api/db?action=password", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ userId: "u-1", password: "new-password-123" }),
  }));
  assert.equal(res.status, 403);
  assert.ok(!calls.includes("readJsonBody"), "body must not be read for a non-Super Admin");
  assert.ok(!calls.includes("setPassword"));
});

// ── F. Phase 2.10C — 409 save-conflict contract ────────────────────────────

test("RUNTIME: Phase 2.10C — POST save version conflict -> 409 with the authoritative { state, version } (identical to GET /api/db)", async () => {
  calls.length = 0;
  as(SA);
  const get = await route.GET(req("https://app.test/api/db"));
  assert.equal(get.status, 200);
  const authoritative = await get.json();
  g.__saveConflict = "stale-version";
  const res = await route.POST(req("https://app.test/api/db?action=save", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://app.test" },
    body: JSON.stringify({ state: "{\"users\":[]}", version: 1 }),
  }));
  g.__saveConflict = undefined;
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), authoritative, "409 must carry exactly what GET /api/db returns — never fabricated or stale state");
  assert.ok(calls.some((c) => String(c).startsWith("saveState")), "the save attempt ran");
  assert.ok(calls.includes("readJsonBody") && calls.includes("validateState"), "auth + request guards + validation still ran before the conflict was detected");
});

test("RUNTIME: Phase 2.10C — PUT save version conflict -> 409 with the authoritative { state, version }", async () => {
  calls.length = 0;
  as(SA);
  const get = await route.GET(req("https://app.test/api/db"));
  assert.equal(get.status, 200);
  const authoritative = await get.json();
  g.__saveConflict = "stale-version";
  const res = await route.PUT(req("https://app.test/api/db?action=save", {
    method: "PUT",
    headers: { "content-type": "application/json", origin: "https://app.test" },
    body: JSON.stringify({ state: "{\"users\":[]}", version: 6 }),
  }));
  g.__saveConflict = undefined;
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), authoritative, "PUT 409 must carry the same authoritative row GET would return");
});

test("RUNTIME: Phase 2.10C — conflict with no authoritative state -> explicit 409 error, never fabricated state", async () => {
  calls.length = 0;
  as(SA);
  g.__saveConflict = "no-row";
  const res = await route.POST(req("https://app.test/api/db?action=save", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "https://app.test" },
    body: JSON.stringify({ state: "{}", version: 3 }),
  }));
  g.__saveConflict = undefined;
  assert.equal(res.status, 409);
  assert.deepEqual(await res.json(), { error: "Conflict: another writer saved first. Reload and try again." });
});

// ── G. Phase 2.14 — operational save authorization ──────────────────────────

test("RUNTIME: Phase 2.14 — Manager with stock.receive can create a receipt", async () => {
  calls.length = 0;
  as({ id: "u-3", name: "Manager", role: "Manager", active: true });
  g.__stateVersion = 7;
  g.__stateJson = JSON.stringify({
    users: [{ id: "u-3", name: "Manager", role: "Manager", active: true, backupAccess: false }],
    perms: { Manager: ["product.manage", "stock.receive", "stock.issue", "stock.adjust", "return.manage", "vendor.manage", "employee.manage", "asset.manage", "report.view"] },
    products: [{ id: "p-1", code: "ST-001", name: "Paper", unitCost: 350, status: "Active" }],
    receipts: [],
    ledger: [],
    vendors: [{ id: "v-1", name: "Vendor Co", contact: "", phone: "", email: "", address: "", notes: "", status: "Active" }],
    companies: [],
    departments: [],
    employees: [],
    adjustments: [],
    damages: [],
    assets: [],
    approvals: [],
    audit: [],
    counters: {},
    settings: {},
  });
  const clientState = JSON.parse(g.__stateJson);
  clientState.receipts = [{ id: "r-1", no: "GRN-001", date: "2026-01-15", vendorId: "v-1", invoiceNo: "INV-001", challanNo: "CH-001", receivedBy: "u-3", destination: "Main Store", notes: "", status: "Received", createdBy: "Manager", lines: [{ productId: "p-1", qty: 10, unitPrice: 350 }] }];
  clientState.products = [{ id: "p-1", code: "ST-001", name: "Paper", unitCost: 350, status: "Active" }];
  clientState.ledger = [{ id: "l-1", at: "2026-01-15", date: "2026-01-15", productId: "p-1", type: "Receive", qty: 10, ref: "GRN-001", party: "Vendor Co", by: "u-3", note: "Challan CH-001 / Invoice INV-001" }];
  clientState.counters = { GRN: 1 };

  const res = await route.PUT(req("https://app.test/api/db?action=save", {
    method: "PUT",
    headers: { "content-type": "application/json", origin: "https://app.test" },
    body: JSON.stringify({ state: JSON.stringify(clientState), version: 7 }),
  }));
  const body = await res.json();
  assert.equal(res.status, 200, `Manager save should succeed: ${JSON.stringify(body)}`);
  assert.equal(body.ok, true);
  assert.ok(calls.some((c) => String(c).startsWith("saveState")), "saveState should be called");
  assert.ok(g.__stateJson.includes("GRN-001"), "receipt number should be in saved state");
});

test("RUNTIME: Phase 2.14 — Manager cannot modify users (protected group)", async () => {
  calls.length = 0;
  as({ id: "u-3", name: "Manager", role: "Manager", active: true });
  g.__stateVersion = 7;
  g.__stateJson = JSON.stringify({
    users: [{ id: "u-3", name: "Manager", role: "Manager", active: true, backupAccess: false }],
    perms: { Manager: ["product.manage", "stock.receive", "stock.issue", "stock.adjust", "return.manage", "vendor.manage", "employee.manage", "asset.manage", "report.view"] },
    products: [],
    receipts: [],
    ledger: [],
    vendors: [],
    companies: [],
    departments: [],
    employees: [],
    adjustments: [],
    damages: [],
    assets: [],
    approvals: [],
    audit: [],
    counters: {},
    settings: {},
  });
  const clientState = JSON.parse(g.__stateJson);
  clientState.users.push({ id: "u-99", name: "Hacker", role: "Super Admin", active: true, backupAccess: false, employeeId: "", createdBy: "u-3", createdAt: "2026-01-15" });

  const res = await route.PUT(req("https://app.test/api/db?action=save", {
    method: "PUT",
    headers: { "content-type": "application/json", origin: "https://app.test" },
    body: JSON.stringify({ state: JSON.stringify(clientState), version: 7 }),
  }));
  const body = await res.json();
  assert.equal(res.status, 200, `Manager save should succeed (unauthorized changes stripped): ${JSON.stringify(body)}`);
  assert.equal(body.ok, true);
  const savedJson = JSON.parse(g.__stateJson);
  assert.equal(savedJson.users.length, 1, "unauthorized user addition should be stripped");
  assert.equal(savedJson.users[0].id, "u-3", "original user should remain");
});

test("RUNTIME: Phase 2.14 — Receptionist with stock.issue can create an issue", async () => {
  calls.length = 0;
  as({ id: "u-4", name: "Receptionist", role: "Receptionist", active: true });
  g.__stateVersion = 7;
  g.__stateJson = JSON.stringify({
    users: [{ id: "u-4", name: "Receptionist", role: "Receptionist", active: true, backupAccess: false }],
    perms: { Receptionist: ["stock.receive", "stock.issue", "return.manage", "report.view"] },
    products: [{ id: "p-1", code: "ST-001", name: "Paper", unitCost: 350, status: "Active" }],
    employees: [{ id: "e-1", empId: "EMP-001", name: "Demo Employee", companyId: "c-1", departmentId: "d-1", designation: "Executive", joiningDate: "2026-01-01", phone: "", email: "", photo: "", status: "Active", leftDate: "", clearanceNote: "", transfers: [] }],
    issues: [],
    ledger: [],
    vendors: [],
    companies: [],
    departments: [],
    receipts: [],
    adjustments: [],
    damages: [],
    assets: [],
    approvals: [],
    audit: [],
    counters: {},
    settings: {},
  });
  const newIssue = { id: "i-1", no: "ISS-001", date: "2026-01-15", recipientType: "Employee", usage: "Office", employeeId: "e-1", departmentId: "", recipientName: "", recipientOrg: "", event: "Office use", purpose: "Testing", lines: [{ productId: "p-1", qty: 5, unitCost: 350, returnedQty: 0, lostQty: 0 }], issuedBy: "Receptionist", handover: "Direct", intermediary: "", notes: "", status: "Pending Approval", pin: "1234", ackAt: "", ackBy: "", createdBy: "Receptionist" };
  const clientState = JSON.parse(g.__stateJson);
  clientState.issues = [newIssue];
  clientState.ledger = [{ id: "l-1", at: "2026-01-15", date: "2026-01-15", productId: "p-1", type: "Issue", qty: -5, ref: "ISS-001", party: "Demo Employee", by: "Receptionist", note: "Testing" }];
  clientState.counters = { ISS: 1 };

  const res = await route.PUT(req("https://app.test/api/db?action=save", {
    method: "PUT",
    headers: { "content-type": "application/json", origin: "https://app.test" },
    body: JSON.stringify({ state: JSON.stringify(clientState), version: 7 }),
  }));
  const body = await res.json();
  assert.equal(res.status, 200, `Receptionist save should succeed: ${JSON.stringify(body)}`);
  assert.equal(body.ok, true);
  assert.ok(g.__stateJson.includes("ISS-001"), "issue number should be in saved state");
});

test("RUNTIME: Phase 2.14 — Receptionist cannot modify products.unitCost (no product.manage)", async () => {
  calls.length = 0;
  as({ id: "u-4", name: "Receptionist", role: "Receptionist", active: true });
  g.__stateVersion = 7;
  g.__stateJson = JSON.stringify({
    users: [{ id: "u-4", name: "Receptionist", role: "Receptionist", active: true, backupAccess: false }],
    perms: { Receptionist: ["stock.receive", "stock.issue", "return.manage", "report.view"] },
    products: [{ id: "p-1", code: "ST-001", name: "Paper", unitCost: 350, status: "Active" }],
    receipts: [],
    ledger: [],
    vendors: [],
    companies: [],
    departments: [],
    employees: [],
    adjustments: [],
    damages: [],
    assets: [],
    approvals: [],
    audit: [],
    counters: {},
    settings: {},
  });
  const clientState = JSON.parse(g.__stateJson);
  clientState.products[0].unitCost = 999999;

  const res = await route.PUT(req("https://app.test/api/db?action=save", {
    method: "PUT",
    headers: { "content-type": "application/json", origin: "https://app.test" },
    body: JSON.stringify({ state: JSON.stringify(clientState), version: 7 }),
  }));
  const body = await res.json();
  assert.equal(res.status, 200, `Receptionist save should succeed (unauthorized changes stripped): ${JSON.stringify(body)}`);
  assert.equal(body.ok, true);
  const savedJson = JSON.parse(g.__stateJson);
  assert.equal(savedJson.products[0].unitCost, 350, "unauthorized product cost change should be stripped");
});

test("RUNTIME: Phase 2.14 — stale-version conflict still returns 409 for non-Super-Admin", async () => {
  calls.length = 0;
  as({ id: "u-3", name: "Manager", role: "Manager", active: true });
  g.__stateVersion = 7;
  g.__stateJson = JSON.stringify({
    users: [{ id: "u-3", name: "Manager", role: "Manager", active: true, backupAccess: false }],
    perms: { Manager: ["stock.receive"] },
    products: [],
    receipts: [],
    ledger: [],
    vendors: [],
    companies: [],
    departments: [],
    employees: [],
    adjustments: [],
    damages: [],
    assets: [],
    approvals: [],
    audit: [],
    counters: {},
    settings: {},
  });
  g.__saveConflict = "stale-version";
  const res = await route.PUT(req("https://app.test/api/db?action=save", {
    method: "PUT",
    headers: { "content-type": "application/json", origin: "https://app.test" },
    body: JSON.stringify({ state: JSON.stringify({ users: [], products: [], receipts: [], ledger: [], vendors: [], companies: [], departments: [], employees: [], adjustments: [], damages: [], assets: [], approvals: [], audit: [], counters: {}, settings: {} }), version: 5 }),
  }));
  g.__saveConflict = undefined;
  assert.equal(res.status, 409, "stale version should return 409");
  const body = await res.json();
  assert.ok(body.state, "409 should include authoritative state");
  assert.equal(body.version, 7, "409 should include server version");
});

// ── D. Unknown action fails closed ─────────────────────────────────────────

test("RUNTIME: unknown action -> 404 on GET/POST/PUT", async () => {
  as(SA);
  assert.equal((await route.GET(req("https://app.test/api/db?action=bogus"))).status, 404);
  assert.equal((await route.POST(req("https://app.test/api/db?action=bogus", { method: "POST", body: "{}" }))).status, 404);
  assert.equal((await route.PUT(req("https://app.test/api/db?action=bogus", { method: "PUT", body: "{}" }))).status, 404);
});

// ── Backup & restore — mechanism level (real route code, fakes) ─────────────

const BR_STATE = JSON.stringify({
  users: [{ id: "u-1", name: "MD / Super Admin", role: "Super Admin", active: true, backupAccess: true }],
  companies: [], departments: [], employees: [], vendors: [], products: [],
  receipts: [], issues: [], returns: [], adjustments: [], damages: [], assets: [],
  ledger: [], approvals: [], audit: [],
  perms: {}, settings: {}, counters: {},
  return_allocs: [], return_lines: [], asset_history: [],
});

function postRestore(state: unknown, user: unknown) {
  as(user);
  return route.POST(req("https://app.test/api/db?action=restore", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ state: state as never, version: null }),
  }));
}

test("RUNTIME: GET /api/db?action=backup returns the state with the _attachments envelope", async () => {
  calls.length = 0;
  as(SA);
  g.__stateJson = BR_STATE;
  g.__stateVersion = 9;
  const res = await route.GET(req("https://app.test/api/db?action=backup"));
  assert.equal(res.status, 200);
  const body = await res.json();
  // Backup is the state blob itself plus the attachment envelope (v1).
  assert.equal(body.users.length, 1);
  assert.equal(body.users[0].role, "Super Admin");
  assert.equal(body._attachments.format, "pids-attachments-v1");
  assert.ok(Array.isArray(body._attachments.files), "files envelope present (empty when storage empty)");
});

test("RUNTIME: backup requires Super Admin or backupAccess:true; others 403", async () => {
  as({ ...SUB, backupAccess: true }); // Sub Admin — allowed by flag
  g.__stateJson = BR_STATE;
  g.__stateVersion = 9;
  const subRes = await route.GET(req("https://app.test/api/db?action=backup"));
  assert.equal(subRes.status, 200, "Sub Admin with backupAccess=true may back up");

  // A user whose state record has backupAccess=false is denied (no role exception).
  const mgrState = JSON.parse(BR_STATE);
  mgrState.users = [{ id: "u-2", name: "Sub Admin (Demo)", role: "Manager", active: true, backupAccess: false }];
  g.__stateJson = JSON.stringify(mgrState);
  as(SUB); // signed in without the flag
  const mgrRes = await route.GET(req("https://app.test/api/db?action=backup"));
  assert.equal(mgrRes.status, 403, "backupAccess=false must be denied");
});

test("RUNTIME: POST /api/db?action=restore accepts valid state; rejects invalid JSON; Super-Admin-only", async () => {
  as(SA);
  g.__stateVersion = 3;
  calls.length = 0;
  const okRes = await postRestore(BR_STATE, SA);
  assert.equal(okRes.status, 200, JSON.stringify(await okRes.json().catch(() => null)) ?? "");
  assert.ok(calls.some((c) => c === "saveStateWithAttachmentMetadata:3"), "restore must save state and metadata against current version in one call");
  assert.deepEqual(g.__restoreMetadata ?? [], [], "empty attachment envelopes use an explicit metadata set");

  const badRes = await postRestore("not json{", SA);
  assert.equal(badRes.status, 400, "malformed JSON must be rejected");

  const denied = await postRestore(BR_STATE, { id: "u-3", name: "Manager", role: "Manager", active: true });
  assert.equal(denied.status, 403, "non-Super-Admin restore must be denied");
});

test("RUNTIME: restore returns 409 on stale-version conflict and does not claim success", async () => {
  as(SA);
  g.__stateVersion = 5;
  g.__stateJson = BR_STATE;
  g.__saveConflict = "stale-version";
  calls.length = 0;
  const res = await postRestore(BR_STATE, SA);
  g.__saveConflict = undefined;
  assert.equal(res.status, 409);
  const body = await res.json().catch(() => ({}));
  assert.equal(body.error, "Restore conflict.");
  assert.ok(calls.some((c) => c === "saveStateWithAttachmentMetadata:5"), "restore attempted atomic CAS with current version");
});

after(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

test("RUNTIME: a receptionist issues a client gift without approval and can maintain the client list", async () => {
  calls.length = 0;
  as({ id: "u-4", name: "Receptionist", role: "Receptionist", active: true });
  g.__stateVersion = 7;
  g.__stateJson = JSON.stringify({
    users: [{ id: "u-4", name: "Receptionist", role: "Receptionist", active: true, backupAccess: false }],
    perms: { Receptionist: ["stock.issue"] },
    products: [{ id: "p-1", code: "MG-01", name: "Mug", unitCost: 220, status: "Active" }],
    receipts: [], issues: [], returns: [], adjustments: [], damages: [], assets: [],
    ledger: [{ id: "l-0", at: "2026-01-01", date: "2026-01-01", productId: "p-1", type: "Opening", qty: 10, ref: "OPEN", party: "", by: "System", note: "" }],
    approvals: [], audit: [], counters: {}, clients: [],
    settings: { approvals: { receipt: false, issue: false, adjustment: true, vendorReturn: true, userDeactivate: true } },
  });
  const clientState = JSON.parse(g.__stateJson);
  clientState.clients = [{ id: "cl-1", name: "Mr. Rahman", organization: "ABC Traders", phone: "", email: "", address: "", notes: "", status: "Active", createdAt: "2026-01-15", createdBy: "Receptionist" }];
  clientState.issues = [{ id: "is-1", no: "ISS-001", date: "2026-01-15", recipientType: "Client", usage: "Gift", employeeId: "", departmentId: "", recipientName: "Mr. Rahman", recipientOrg: "ABC Traders", event: "", purpose: "", lines: [{ productId: "p-1", qty: 1, unitCost: 220, returnedQty: 0, lostQty: 0 }], issuedBy: "Receptionist", handover: "Direct", intermediary: "", notes: "", status: "Completed", pin: "", ackAt: "", ackBy: "", createdBy: "Receptionist", clientId: "cl-1" }];
  clientState.ledger = [...clientState.ledger, { id: "l-1", at: "2026-01-15", date: "2026-01-15", productId: "p-1", type: "Issue", qty: -1, ref: "ISS-001", party: "Mr. Rahman", by: "u-4", note: "" }];

  const res = await route.PUT(req("https://app.test/api/db?action=save", {
    method: "PUT",
    headers: { "content-type": "application/json", origin: "https://app.test" },
    body: JSON.stringify({ state: JSON.stringify(clientState), version: 7 }),
  }));
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const saved = JSON.parse(g.__stateJson);
  assert.equal(saved.clients.length, 1, "an issuer can add a client");
  assert.equal(saved.issues[0].status, "Completed", "with the issue rule off, no approval is needed");
  assert.equal(saved.issues[0].clientId, "cl-1");
  assert.equal(saved.ledger.length, 2, "the issue's stock movement is kept");
});

test("RUNTIME: a role without stock.issue cannot change the client list", async () => {
  calls.length = 0;
  as({ id: "u-3", name: "Manager", role: "Manager", active: true });
  g.__stateVersion = 7;
  g.__stateJson = JSON.stringify({
    users: [{ id: "u-3", name: "Manager", role: "Manager", active: true, backupAccess: false }],
    perms: { Manager: ["product.manage"] },
    products: [], receipts: [], issues: [], returns: [], adjustments: [], damages: [], assets: [],
    ledger: [], approvals: [], audit: [], counters: {}, clients: [],
    settings: { approvals: { receipt: false, issue: false, adjustment: true, vendorReturn: true, userDeactivate: true } },
  });
  const clientState = JSON.parse(g.__stateJson);
  clientState.clients = [{ id: "cl-1", name: "Someone", organization: "", phone: "", email: "", address: "", notes: "", status: "Active", createdAt: "2026-01-15", createdBy: "Manager" }];
  const res = await route.PUT(req("https://app.test/api/db?action=save", {
    method: "PUT",
    headers: { "content-type": "application/json", origin: "https://app.test" },
    body: JSON.stringify({ state: JSON.stringify(clientState), version: 7 }),
  }));
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  assert.deepEqual(JSON.parse(g.__stateJson).clients, [], "the server keeps its own client list");
});

function openingFixture(perms: string[]) {
  calls.length = 0;
  as({ id: "u-3", name: "Manager", role: "Manager", active: true });
  g.__stateVersion = 7;
  g.__stateJson = JSON.stringify({
    users: [{ id: "u-3", name: "Manager", role: "Manager", active: true, backupAccess: false }],
    perms: { Manager: perms },
    products: [{ id: "p-old", code: "OLD-1", name: "Existing", unitCost: 10, status: "Active" }],
    receipts: [], issues: [], returns: [], adjustments: [], damages: [], assets: [],
    ledger: [], approvals: [], audit: [], counters: {},
    settings: { approvals: { receipt: false, issue: false, adjustment: true, vendorReturn: true, userDeactivate: true } },
  });
  const clientState = JSON.parse(g.__stateJson);
  clientState.products = [...clientState.products, { id: "p-new", code: "NEW-1", name: "New", unitCost: 10, status: "Active" }];
  const opening = (id: string, productId: string, ref: string, qty = 25) => ({ id, at: "2026-01-15", date: "2026-01-15", productId, type: "Opening", qty, ref, party: "Opening stock", by: "Manager", note: "" });
  return { clientState, opening };
}
async function saveAs(clientState: unknown) {
  const res = await route.PUT(req("https://app.test/api/db?action=save", {
    method: "PUT",
    headers: { "content-type": "application/json", origin: "https://app.test" },
    body: JSON.stringify({ state: JSON.stringify(clientState), version: 7 }),
  }));
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  assert.ok(g.__stateJson, "the route must have saved state");
  return JSON.parse(g.__stateJson);
}

test("RUNTIME: a manager's opening stock for a newly created product is kept", async () => {
  const { clientState, opening } = openingFixture(["product.manage"]);
  clientState.ledger = [opening("l-1", "p-new", "OPEN-NEW-1")];
  const saved = await saveAs(clientState);
  assert.equal(saved.products.length, 2);
  assert.deepEqual(saved.ledger.map((e: { id: string }) => e.id), ["l-1"], "opening stock must not be silently dropped");
});

test("RUNTIME: opening stock cannot be added to an existing product, twice, or without product.manage", async () => {
  {
    const { clientState, opening } = openingFixture(["product.manage"]);
    clientState.ledger = [opening("l-1", "p-old", "OPEN-OLD-1"), opening("l-2", "p-new", "OPEN-NEW-1"), opening("l-3", "p-new", "OPEN-NEW-1")];
    const saved = await saveAs(clientState);
    assert.deepEqual(saved.ledger.map((e: { id: string }) => e.id), ["l-2"], "only one opening entry, only for the new product");
  }
  {
    const { clientState, opening } = openingFixture(["stock.issue"]);
    clientState.ledger = [opening("l-1", "p-new", "OPEN-NEW-1")];
    const saved = await saveAs(clientState);
    assert.deepEqual(saved.ledger, [], "without product.manage nothing is accepted");
  }
});

function receivingFixture(perms: string[]) {
  calls.length = 0;
  as({ id: "u-4", name: "Receptionist", role: "Receptionist", active: true });
  g.__stateVersion = 7;
  g.__stateJson = JSON.stringify({
    users: [{ id: "u-4", name: "Receptionist", role: "Receptionist", active: true, backupAccess: false }],
    perms: { Receptionist: perms },
    vendors: [{ id: "v-1", name: "Prime", status: "Active" }],
    products: [{ id: "p-1", code: "PEN", name: "Pen", unitCost: 10, status: "Active" }],
    receipts: [{ id: "rc-old", no: "GRN-OLD", date: "2026-01-01", vendorId: "v-1", invoiceNo: "", challanNo: "", challanImage: "", receivedBy: "Store", destination: "Main Store", notes: "", lines: [{ productId: "p-1", qty: 5, unitPrice: 10 }], status: "Received", createdBy: "Store" }],
    issues: [], returns: [], adjustments: [], damages: [], assets: [],
    ledger: [{ id: "l-0", at: "2026-01-01", date: "2026-01-01", productId: "p-1", type: "Receive", qty: 5, ref: "GRN-OLD", party: "Prime", by: "u-4", note: "" }],
    approvals: [], audit: [], counters: {},
    settings: { approvals: { receipt: false, issue: false, adjustment: true, vendorReturn: true, userDeactivate: true } },
  });
  return JSON.parse(g.__stateJson);
}

test("RUNTIME: a receptionist's receipt updates the product's latest price on the server", async () => {
  const clientState = receivingFixture(["stock.receive"]);
  clientState.products[0].unitCost = null; // costs are hidden from this role
  clientState.receipts = [{ id: "rc-1", no: "GRN-1", date: "2026-01-15", vendorId: "v-1", invoiceNo: "", challanNo: "", challanImage: "", receivedBy: "Store", destination: "Main Store", notes: "", lines: [{ productId: "p-1", qty: 50, unitPrice: 12 }], status: "Received", createdBy: "Receptionist", source: "Vendor" }, ...clientState.receipts];
  clientState.ledger = [...clientState.ledger, { id: "l-1", at: "2026-01-15", date: "2026-01-15", productId: "p-1", type: "Receive", qty: 50, ref: "GRN-1", party: "Prime", by: "u-4", note: "" }];
  const saved = await saveAs(clientState);
  assert.equal(saved.ledger.length, 2, "the stock entry is accepted");
  assert.equal(saved.products[0].unitCost, 12, "the receipt price reaches the product without product permission");
});

test("RUNTIME: only an approver can cancel a received receipt", async () => {
  const clientState = receivingFixture(["stock.receive"]);
  clientState.receipts[0] = { ...clientState.receipts[0], status: "Cancelled", cancelReason: "mistake" };
  clientState.ledger = [...clientState.ledger, { id: "l-c", at: "2026-01-15", date: "2026-01-15", productId: "p-1", type: "Receipt Cancelled", qty: -5, ref: "GRN-OLD", party: "Receipt cancelled", by: "u-4", note: "mistake" }];
  const saved = await saveAs(clientState);
  assert.equal(saved.receipts[0].status, "Received", "status stays received for a non-approver");
  assert.equal(saved.ledger.length, 1, "and no stock is taken out");

  const approver = receivingFixture(["stock.receive", "approve"]);
  approver.receipts[0] = { ...approver.receipts[0], status: "Cancelled", cancelReason: "mistake" };
  approver.ledger = [...approver.ledger, { id: "l-c", at: "2026-01-15", date: "2026-01-15", productId: "p-1", type: "Receipt Cancelled", qty: -5, ref: "GRN-OLD", party: "Receipt cancelled", by: "u-4", note: "mistake" }];
  const ok = await saveAs(approver);
  assert.equal(ok.receipts[0].status, "Cancelled");
  assert.equal(ok.ledger.length, 2, "an approver's cancellation reverses the stock");
});
