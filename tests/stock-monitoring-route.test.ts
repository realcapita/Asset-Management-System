import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { seedDb, stockMap } from "../lib/inventory-ops.ts";
import type { Db } from "../lib/inventory-ops.ts";
import { monitoringFor, notifications } from "../lib/stock-monitoring.ts";

/**
 * Runtime execution of app/api/stock-monitoring/route.ts with auth, storage
 * and request guards faked. The route's own action branching, RBAC checks and
 * payload validation run unchanged; no real database or session is touched.
 */
const ROUTE_SRC = readFileSync(
  fileURLToPath(new URL("../app/api/stock-monitoring/route.ts", import.meta.url)),
  "utf8",
);
const tmpDir = path.join(fileURLToPath(new URL(".", import.meta.url)), ".stock-monitoring-route");
mkdirSync(tmpDir, { recursive: true });
const ROUTE_COPY = path.join(tmpDir, "route.ts");

writeFileSync(path.join(tmpDir, "fake-next-server.ts"), `
export const NextResponse = {
  json(data, { status = 200 } = {}) {
    return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  },
};
`);

writeFileSync(path.join(tmpDir, "fake-auth.ts"), `
export async function sessionUser() {
  globalThis.__calls.push("sessionUser");
  return globalThis.__sessionUser ?? null;
}
`);

writeFileSync(path.join(tmpDir, "fake-db-runtime.ts"), `
export async function loadState() {
  globalThis.__calls.push("loadState");
  const json = globalThis.__monitorState;
  return json ? { json, version: globalThis.__monitorVersion } : null;
}
`);

writeFileSync(path.join(tmpDir, "fake-request-guard.ts"), `
export const REQUEST_BODY_LIMITS = { authSmall: 8 * 1024 };
export function requestOriginIsTrusted(req) {
  globalThis.__calls.push("requestOriginIsTrusted");
  const origin = req.headers.get("origin");
  if (origin === null) return true;
  try { return origin === new URL(req.url).origin; } catch { return false; }
}
export async function readJsonBody(req, limit) {
  globalThis.__calls.push("readJsonBody");
  if (!requestOriginIsTrusted(req)) return { ok: false, status: 403, error: "Cross-origin request rejected." };
  if ((req.headers.get("content-type") ?? "").split(";")[0].trim() !== "application/json") {
    return { ok: false, status: 400, error: "Content-Type must be application/json." };
  }
  const raw = new TextDecoder().decode(new Uint8Array(await req.arrayBuffer()));
  if (raw.length > limit) return { ok: false, status: 413, error: "Request body too large." };
  try {
    const body = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("shape");
    return { ok: true, body };
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON." };
  }
}
`);

// Executes the server-owned action callback against in-memory authoritative
// state. This proves the route's persisted-permission checks and that only a
// successful transformed state is committed.
writeFileSync(path.join(tmpDir, "fake-monitoring-store.ts"), `
export async function runMonitoringAction(action, actor) {
  globalThis.__calls.push("runMonitoringAction");
  let db;
  try { db = JSON.parse(globalThis.__monitorState || "null"); }
  catch { return { ok: false, error: "Unable to read state.", status: 400 }; }
  if (!db) return { ok: false, error: "No application state exists yet.", status: 400 };
  const result = action(db, actor, globalThis.__monitorAt);
  if (!result.ok) return { ok: false, error: result.error, status: 400 };
  globalThis.__monitorState = JSON.stringify(result.db);
  globalThis.__monitorVersion += 1;
  return { ok: true, version: globalThis.__monitorVersion };
}
`);

const rewritten = ROUTE_SRC
  .replace('from "next/server"', 'from "./fake-next-server.ts"')
  .replace('from "../../../lib/auth.ts"', 'from "./fake-auth.ts"')
  .replace('from "../../../lib/db-runtime.ts"', 'from "./fake-db-runtime.ts"')
  .replace('from "../../../lib/request-guard.ts"', 'from "./fake-request-guard.ts"')
  .replace('from "../../../lib/stock-monitoring-store.ts"', 'from "./fake-monitoring-store.ts"')
  .replace('from "../../../lib/stock-monitoring.ts"', 'from "../../lib/stock-monitoring.ts"')
  .replace('from "../../../lib/inventory-ops.ts"', 'from "../../lib/inventory-ops.ts"');
assert.ok(!rewritten.includes("../../../lib/"), "all lib imports must be redirected");
writeFileSync(ROUTE_COPY, rewritten);

const g = globalThis as unknown as {
  __calls: string[];
  __sessionUser: unknown;
  __monitorState: string;
  __monitorVersion: number;
  __monitorAt: string;
};
g.__calls = [];
g.__sessionUser = null;
g.__monitorState = "";
g.__monitorVersion = 0;
g.__monitorAt = "2026-01-02T09:00:00.000Z";

const route = (await import(pathToFileURL(ROUTE_COPY).href)) as {
  GET(req: Request): Promise<Response>;
  POST(req: Request): Promise<Response>;
};

after(() => rmSync(tmpDir, { recursive: true, force: true }));

const SA = { id: "u-sa", name: "Super Admin", role: "Super Admin" };
const MANAGER = { id: "u-m", name: "Manager", role: "Manager" };
const RECEPTIONIST = { id: "u-r", name: "Receptionist", role: "Receptionist" };

function reset(rolePerms: Record<string, string[]>): Db {
  const state = seedDb();
  for (const [role, perms] of Object.entries(rolePerms)) {
    (state.perms as unknown as Record<string, string[]>)[role] = perms;
  }
  g.__monitorState = JSON.stringify(state);
  g.__monitorVersion = 4;
  g.__calls = [];
  g.__sessionUser = null;
  return state;
}

function post(body: unknown, origin = "https://app.test") {
  return new Request("https://app.test/api/stock-monitoring", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify(body),
  });
}

test("ROUTE: unauthenticated and cross-origin monitoring actions are rejected before storage", async () => {
  reset({});
  let res = await route.POST(post({ action: "confirm-initial", productId: "p-1", qty: 1 }));
  assert.equal(res.status, 401);
  assert.ok(!g.__calls.includes("readJsonBody"), "auth runs before body parsing");

  g.__sessionUser = SA;
  res = await route.POST(post({ action: "confirm-initial", productId: "p-1", qty: 1 }, "https://evil.test"));
  assert.equal(res.status, 403);
  assert.ok(!g.__calls.includes("runMonitoringAction"), "cross-origin never reaches the save action");
});

test("ROUTE: confirmation uses persisted permissions and commits only on success", async () => {
  const state = reset({ Manager: ["stock.receive"], Receptionist: [] });
  const product = state.products[0];
  const qty = stockMap(state.ledger)[product.id] ?? 0;
  g.__sessionUser = RECEPTIONIST;

  let res = await route.POST(post({ action: "confirm-initial", productId: product.id, qty }));
  assert.equal(res.status, 400);
  assert.match(String((await res.json() as { error: string }).error), /permission/i);
  assert.equal(monitoringFor(JSON.parse(g.__monitorState) as Db, product.id), undefined, "denied action must not persist");

  g.__sessionUser = MANAGER;
  res = await route.POST(post({ action: "confirm-initial", productId: product.id, qty }));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, version: 5 });
  const saved = JSON.parse(g.__monitorState) as Db;
  assert.equal(monitoringFor(saved, product.id)?.baselineQty, qty);
  assert.equal(saved.audit.filter((a) => a.action === "Confirm Initial Stock").length, 1);
});

test("ROUTE: initial confirmation cannot bypass an enabled adjustment approval", async () => {
  const state = reset({ Manager: ["stock.receive", "product.manage"] });
  state.settings.approvals.adjustment = true;
  g.__monitorState = JSON.stringify(state);
  const product = state.products[0];
  const qty = (stockMap(state.ledger)[product.id] ?? 0) + 5;
  g.__sessionUser = MANAGER;

  const res = await route.POST(post({ action: "confirm-initial", productId: product.id, qty }));
  assert.equal(res.status, 400);
  assert.match(String((await res.json() as { error: string }).error), /authorized|adjustment|permission/i);
  const saved = JSON.parse(g.__monitorState) as Db;
  assert.equal(saved.adjustments.length, 0, "a denied confirmation must not append an applied adjustment");
  assert.equal(monitoringFor(saved, product.id), undefined, "a denied confirmation must not persist a baseline");
});

test("ROUTE: an approver may confirm a differing initial stock quantity", async () => {
  const state = reset({ "Sub Admin": ["stock.receive", "product.manage", "approve"] });
  state.settings.approvals.adjustment = true;
  g.__monitorState = JSON.stringify(state);
  const product = state.products[0];
  const qty = (stockMap(state.ledger)[product.id] ?? 0) + 5;
  g.__sessionUser = { id: "u-sa2", name: "Sub Admin", role: "Sub Admin" };

  const res = await route.POST(post({ action: "confirm-initial", productId: product.id, qty }));
  assert.equal(res.status, 200, JSON.stringify(await res.clone().json()));
  const saved = JSON.parse(g.__monitorState) as Db;
  assert.equal(saved.adjustments.length, 1, "an approver's correction is recorded through the adjustment ledger");
  assert.equal(monitoringFor(saved, product.id)?.baselineQty, qty);
});

test("ROUTE: baseline correction requires product.manage even after confirmation", async () => {
  const state = reset({ Manager: ["stock.receive"] });
  const product = state.products[0];
  const qty = stockMap(state.ledger)[product.id] ?? 0;
  g.__sessionUser = MANAGER;
  assert.equal((await route.POST(post({ action: "confirm-initial", productId: product.id, qty }))).status, 200);

  let res = await route.POST(post({ action: "correct-baseline", productId: product.id, qty: qty + 10, reason: "Recount" }));
  assert.equal(res.status, 400);
  assert.match(String((await res.json() as { error: string }).error), /permission/i);

  g.__sessionUser = SA;
  res = await route.POST(post({ action: "correct-baseline", productId: product.id, qty: qty + 10, reason: "Recount" }));
  assert.equal(res.status, 200);
  const saved = JSON.parse(g.__monitorState) as Db;
  assert.equal(monitoringFor(saved, product.id)?.baselineQty, qty + 10);
  assert.equal(monitoringFor(saved, product.id)?.history.length, 2);
});

test("ROUTE: acknowledge/resolve require stock permissions and preserve history", async () => {
  const state = reset({ Receptionist: [] });
  const product = state.products[0];
  const qty = stockMap(state.ledger)[product.id] ?? 0;
  g.__sessionUser = SA;
  assert.equal((await route.POST(post({ action: "confirm-initial", productId: product.id, qty }))).status, 200);

  // Create a real decrease alert through the domain module, then persist it.
  const confirmed = JSON.parse(g.__monitorState) as Db;
  const { reconcileStockMonitoring } = await import("../lib/stock-monitoring.ts");
  const alerted = reconcileStockMonitoring(
    {
      ...confirmed,
      ledger: [
        ...confirmed.ledger,
        {
          id: "route-issue", at: g.__monitorAt, date: g.__monitorAt.slice(0, 10), productId: product.id,
          type: "Issue", qty: -10, ref: "ROUTE-ISSUE", party: "Test", by: "Manager", note: "Route test decrease",
        },
      ],
    },
    g.__monitorAt,
  );
  g.__monitorState = JSON.stringify(alerted);
  const alertId = notifications(alerted)[0]?.id;
  assert.ok(alertId);

  g.__sessionUser = RECEPTIONIST;
  let res = await route.POST(post({ action: "acknowledge", notificationId: alertId }));
  assert.equal(res.status, 400);

  const withPerm = JSON.parse(g.__monitorState) as Db;
  withPerm.perms.Receptionist = ["stock.issue"] as (typeof withPerm.perms.Receptionist);
  g.__monitorState = JSON.stringify(withPerm);
  g.__sessionUser = { id: "u-i", name: "Issue User", role: "Receptionist" };
  res = await route.POST(post({ action: "acknowledge", notificationId: alertId }));
  assert.equal(res.status, 200);
  const acknowledged = JSON.parse(g.__monitorState) as Db;
  assert.ok(notifications(acknowledged).find((n) => n.id === alertId)?.acknowledgedAt);

  // resolving while condition is still active is rejected
  res = await route.POST(post({ action: "resolve", notificationId: alertId }));
  assert.equal(res.status, 400);
  // replenish to baseline so auto-resolution occurs, then resolve is idempotent
  const db3 = JSON.parse(g.__monitorState) as Db;
  const base = (db3.stockMonitoring ?? []).find((m) => m.productId === product.id)?.baselineQty ?? qty;
  const current = stockMap(db3.ledger)[product.id] ?? 0;
  db3.ledger.push({ id: "recv-res", at: "2026-01-03T00:00:00.000Z", date: "2026-01-03", productId: product.id, type: "Receive", qty: Math.max(0, base - current), unitCost: 0, ref: "R", note: "" } as unknown as Db["ledger"][number]);
  g.__monitorState = JSON.stringify(db3);
  res = await route.POST(post({ action: "resolve", notificationId: alertId }));
  assert.equal(res.status, 200);
  const resolved = JSON.parse(g.__monitorState) as Db;
  const notification = notifications(resolved).find((n) => n.id === alertId);
  assert.equal(notification?.status, "resolved");
});

test("ROUTE: malformed payloads and unknown actions fail closed; GET stays authenticated", async () => {
  const { products } = reset({});
  g.__sessionUser = SA;
  let res = await route.POST(post({ action: "unknown" }));
  assert.equal(res.status, 404);

  res = await route.POST(post({ action: "confirm-initial", productId: products[0].id }));
  assert.equal(res.status, 400);

  res = await route.GET(new Request("https://app.test/api/stock-monitoring"));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, version: g.__monitorVersion });

  g.__sessionUser = null;
  res = await route.GET(new Request("https://app.test/api/stock-monitoring"));
  assert.equal(res.status, 401);
});
