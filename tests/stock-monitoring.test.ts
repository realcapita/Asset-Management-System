import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import type { Db, LedgerEntry, Product } from "../lib/inventory-ops.ts";
import { seedDb } from "../lib/inventory-ops.ts";
import { validateState } from "../lib/validate-state.ts";
import { setupPgHarness, type PgHarness } from "./pg-harness.ts";
import {
  acknowledgeNotification,
  activeNotifications,
  canAcknowledgeAlert,
  canConfirmInitialStock,
  canCorrectBaseline,
  confirmInitialStock,
  correctBaseline,
  monitoringFor,
  monitoringStatus,
  notifications,
  reconcileStockMonitoring,
  resolveNotification,
  thresholdFor,
} from "../lib/stock-monitoring.ts";
import { mergeMonitoringOnSave, runMonitoringAction } from "../lib/stock-monitoring-store.ts";

let harness: PgHarness;
let loadState: typeof import("../lib/db-pg.ts").loadState;
let saveState: typeof import("../lib/db-pg.ts").saveState;
let query: typeof import("../lib/db-pg.ts").query;

before(async () => {
  harness = await setupPgHarness("rcims_ho_integration_test");
  const pg = await import("../lib/db-pg.ts");
  loadState = pg.loadState;
  saveState = pg.saveState;
  query = pg.query;
});

after(async () => {
  await harness?.cleanup();
});

const ACTOR = { id: "u-manager", name: "Test Manager", role: "Manager" };
const T0 = "2026-01-01T09:00:00.000Z";
const T1 = "2026-01-02T09:00:00.000Z";

function ledger(
  id: string,
  productId: string,
  qty: number,
  type: LedgerEntry["type"] = "Opening",
  at = T0,
): LedgerEntry {
  return {
    id,
    at,
    date: at.slice(0, 10),
    productId,
    type,
    qty,
    ref: `REF-${id}`,
    party: "Test party",
    by: ACTOR.name,
    note: "Test ledger entry",
  };
}

/** Two confirmed-able products with a controlled 100-unit opening balance each. */
function fixtureDb(): { db: Db; products: Product[] } {
  const base = seedDb();
  const products = base.products.slice(0, 2);
  assert.equal(products.length, 2, "seed data must contain at least two products");
  const db: Db = {
    ...base,
    products,
    ledger: products.map((p, i) => ledger(`open-${i}`, p.id, 100)),
    adjustments: [],
    issues: [],
    receipts: [],
    audit: [],
    stockMonitoring: [],
    stockNotifications: [],
  };
  return { db, products };
}

function confirm(db: Db, p: Product, qty = 100): Db {
  const result = confirmInitialStock(db, {
    productId: p.id,
    qty,
    actor: ACTOR,
    canAdjust: true,
    at: T0,
  });
  assert.equal(result.ok, true, result.ok ? undefined : result.error);
  return result.ok ? result.db : db;
}

test("monitoring stays inactive until explicit confirmation", () => {
  const { db, products } = fixtureDb();
  assert.equal(monitoringStatus(db, products[0].id), "Pending Confirmation");

  const untouched = reconcileStockMonitoring(db, T1);
  assert.equal(notifications(untouched).length, 0, "no alerts before confirmation");
  assert.equal(untouched.audit.length, 0, "reconciliation alone must not create audit records");

  const confirmed = confirm(db, products[0]);
  const record = monitoringFor(confirmed, products[0].id);
  assert.ok(record);
  assert.equal(record.status, "Monitoring Active");
  assert.equal(record.baselineQty, 100);
  assert.equal(record.thresholdQty, 50);
  assert.equal(record.confirmedAt, T0);
  assert.equal(record.confirmedBy, ACTOR.name);
  assert.equal(record.confirmedByUserId, ACTOR.id);
  assert.equal(record.history.length, 1);
  assert.equal(record.history[0].action, "Confirmed");
  assert.equal(confirmed.audit.filter((a) => a.action === "Confirm Initial Stock").length, 1);
  assert.equal(monitoringStatus(confirmed, products[1].id), "Pending Confirmation");
});

test("real decreases and 50% thresholds create independent, product-specific alerts", () => {
  const { db, products } = fixtureDb();
  let state = confirm(db, products[0]);
  state = confirm(state, products[1]);

  // Product 1 drops to 50: both a decrease and a threshold alert are due.
  // Product 2 drops to 95: only a decrease alert is due.
  const changed: Db = {
    ...state,
    ledger: [
      ...state.ledger,
      ledger("issue-1", products[0].id, -50, "Issue", T1),
      ledger("issue-2", products[1].id, -5, "Issue", T1),
    ],
  };
  const next = reconcileStockMonitoring(changed, T1);
  const p1 = notifications(next).filter((n) => n.productId === products[0].id);
  const p2 = notifications(next).filter((n) => n.productId === products[1].id);

  assert.deepEqual(p1.map((n) => n.type).sort(), ["low_stock_50", "stock_decreased"]);
  assert.deepEqual(p2.map((n) => n.type), ["stock_decreased"]);
  assert.equal(p1.find((n) => n.type === "stock_decreased")?.decreasedBy, 50);
  assert.equal(p1.find((n) => n.type === "stock_decreased")?.ledgerId, "issue-1");
  assert.equal(p1.find((n) => n.type === "low_stock_50")?.thresholdQty, 50);
  assert.equal(p1.find((n) => n.type === "low_stock_50")?.currentQty, 50);
  assert.equal(monitoringFor(next, products[0].id)?.lastStockQty, 50);
  assert.equal(activeNotifications(next).length, 3);
});

test("repeat reconciliation is idempotent; replenishment resolves the threshold cycle only", () => {
  const { db, products } = fixtureDb();
  let state = confirm(db, products[0]);
  state = reconcileStockMonitoring(
    { ...state, ledger: [...state.ledger, ledger("issue", products[0].id, -50, "Issue", T1)] },
    T1,
  );
  const alertCount = notifications(state).length;
  const again = reconcileStockMonitoring(state, "2026-01-03T09:00:00.000Z");
  assert.equal(notifications(again).length, alertCount, "re-running reconciliation must not duplicate alerts");

  const replenished = reconcileStockMonitoring(
    { ...again, ledger: [...again.ledger, ledger("receive", products[0].id, 60, "Receive", "2026-01-04T09:00:00.000Z")] },
    "2026-01-04T09:00:00.000Z",
  );
  const low = notifications(replenished).find((n) => n.type === "low_stock_50");
  assert.equal(low?.status, "resolved");
  assert.ok(low?.resolvedAt);
  assert.ok(low && low.history.length >= 2, "resolution must be appended to history");
  assert.equal(notifications(replenished).find((n) => n.type === "stock_decreased")?.status, "resolved");

  const newLow = reconcileStockMonitoring(
    {
      ...replenished,
      ledger: [...replenished.ledger, ledger("issue-again", products[0].id, -60, "Issue", "2026-01-05T09:00:00.000Z")],
    },
    "2026-01-05T09:00:00.000Z",
  );
  const lows = notifications(newLow).filter((n) => n.type === "low_stock_50");
  assert.equal(lows.length, 2, "a new breach creates a new cycle while history is preserved");
  assert.deepEqual(lows.map((n) => n.cycle).sort(), [1, 2]);
});

test("baseline corrections are audited and recalculate thresholds without changing stock", () => {
  const { db, products } = fixtureDb();
  const confirmed = confirm(db, products[0], 100);
  const stockBefore = confirmed.ledger.reduce((s, e) => s + e.qty, 0);

  const correctedResult = correctBaseline(confirmed, {
    productId: products[0].id,
    qty: 120,
    reason: "Challan quantity rechecked",
    actor: ACTOR,
    at: T1,
  });
  assert.equal(correctedResult.ok, true, correctedResult.ok ? undefined : correctedResult.error);
  assert.ok(correctedResult.ok);
  const corrected = correctedResult.db;
  const record = monitoringFor(corrected, products[0].id);
  assert.equal(record?.baselineQty, 120);
  assert.equal(record?.thresholdQty, thresholdFor(120, record?.thresholdPercent ?? 50));
  assert.equal(record?.revision, 2);
  assert.equal(record?.history.length, 2);
  assert.equal(record?.history[1].action, "Corrected");
  assert.equal(record?.history[1].reason, "Challan quantity rechecked");
  assert.equal(corrected.ledger.reduce((s, e) => s + e.qty, 0), stockBefore, "baseline correction must not move stock");
  assert.equal(corrected.audit.filter((a) => a.action === "Correct Baseline").length, 1);

  const missingReason = correctBaseline(corrected, { productId: products[0].id, qty: 130, reason: "  ", actor: ACTOR, at: T1 });
  assert.equal(missingReason.ok, false);
});

test("acknowledge and resolve preserve notification history and are idempotent", () => {
  const { db, products } = fixtureDb();
  const confirmed = confirm(db, products[0]);
  const alerted = reconcileStockMonitoring(
    { ...confirmed, ledger: [...confirmed.ledger, ledger("issue", products[0].id, -50, "Issue", T1)] },
    T1,
  );
  const target = notifications(alerted)[0];
  assert.ok(target);

  const alertCount = notifications(alerted).length;
  const ack = acknowledgeNotification(alerted, { notificationId: target.id, actor: ACTOR, at: T1 });
  assert.ok(ack.ok);
  const ackAgain = acknowledgeNotification(ack.db, { notificationId: target.id, actor: ACTOR, at: "2026-01-06T09:00:00.000Z" });
  assert.ok(ackAgain.ok);
  assert.equal(ackAgain.db.audit.filter((a) => a.action === "Acknowledge Alert").length, 1, "repeat ack must not duplicate audit");
  assert.equal(notifications(ackAgain.db).length, alertCount, "acknowledgment must not create or delete alerts");

  // Cannot manually resolve while alert condition is still active.
  const blocked = resolveNotification(ackAgain.db, { notificationId: target.id, actor: ACTOR, at: T1 });
  assert.equal(blocked.ok, false);

  // Replenish to baseline so conditions clear; alerts auto-resolve.
  const replenished: Db = { ...ackAgain.db, ledger: [...ackAgain.db.ledger, ledger("recv-r", target.productId, 100, "Receive", "2026-01-07T09:00:00.000Z")] };
  const reconciled = reconcileStockMonitoring(replenished, "2026-01-07T09:00:00.000Z");
  const prodAlerts = notifications(reconciled).filter((n) => n.productId === target.productId);
  assert.ok(prodAlerts.every((n) => n.status === "resolved"), `all alerts should resolve: ${JSON.stringify(prodAlerts.map(n=>({type:n.type,status:n.status,cur:n.currentQty})))}`);
  const resolvedAgain = resolveNotification(reconciled, { notificationId: target.id, actor: ACTOR, at: "2027-01-07T09:00:00.000Z" });
  assert.ok(resolvedAgain.ok);
});

test("RBAC checks use persisted permissions and Super Admin always has monitoring access", () => {
  const { db } = fixtureDb();
  const locked = { ...db, perms: { ...db.perms, Manager: [] } } as Db;
  assert.equal(canConfirmInitialStock(locked, "Manager"), false);
  assert.equal(canCorrectBaseline(locked, "Manager"), false);
  assert.equal(canAcknowledgeAlert(locked, "Manager"), false);
  assert.equal(canConfirmInitialStock(locked, "Super Admin"), true);
  assert.equal(canAcknowledgeAlert(locked, "Super Admin"), true);
});

test("assets do not create monitoring records or alerts", () => {
  const { db, products } = fixtureDb();
  const confirmed = confirm(db, products[0]);
  const withAsset: Db = {
    ...confirmed,
    assets: [...confirmed.assets, {
      id: "asset-1", tag: "AST-1", serial: "SN-1", name: "Laptop", category: "Electronics",
      vendorId: "", companyId: "", purchaseDate: T0.slice(0, 10), warrantyUntil: "", cost: 1000,
      condition: "Good", status: "In Store", holderType: "None", employeeId: "", departmentId: "",
      image: "", notes: "", history: [],
    }],
  };
  const next = reconcileStockMonitoring(withAsset, T1);
  assert.equal(notifications(next).length, 0);
  assert.equal((next.stockMonitoring ?? []).filter((m) => m.productId === "asset-1").length, 0);
});

test("baseline correction upward reconciles active Level 1 alert for current below-baseline stock", () => {
  const { db, products } = fixtureDb();
  const p = products[0];
  // Stock stays 49 throughout; baseline corrected upward from 10 -> 50.
  let state: Db = { ...db, ledger: [ledger("op", p.id, 49, "Opening", T0)] };
  const confirmed = confirmInitialStock(state, { productId: p.id, qty: 49, thresholdPercent: 50, actor: ACTOR, canAdjust: true, at: T0 });
  if (!confirmed.ok) throw new Error(confirmed.error);
  state = confirmed.db;
  const lowered = correctBaseline(state, { productId: p.id, qty: 10, thresholdPercent: 50, reason: "Lower baseline", actor: ACTOR, at: T1 });
  if (!lowered.ok) throw new Error(lowered.error);
  state = lowered.db;
  assert.equal(activeNotifications(state).filter((n) => n.productId === p.id).length, 0);

  const corrected = correctBaseline(state, { productId: p.id, qty: 50, thresholdPercent: 50, reason: "Real baseline is 50", actor: ACTOR, at: "2026-01-03T09:00:00.000Z" });
  if (!corrected.ok) throw new Error(corrected.error);
  const alerts = activeNotifications(corrected.db).filter((n) => n.productId === p.id);
  // 49 < 50 => Level 1 active; 49 <= 25 is false => Level 2 not active
  assert.ok(alerts.some((n) => n.type === "stock_decreased" && n.status === "active"));
  assert.ok(!alerts.some((n) => n.type === "low_stock_50" && n.status === "active"));
  const level1 = alerts.find((n) => n.type === "stock_decreased")!;
  assert.equal(level1.currentQty, 49);
  assert.equal(level1.baselineQty, 50);
  assert.equal(level1.thresholdQty, 25);
});

test("server save transform overrides client monitoring data and derives alerts from the authoritative ledger", () => {
  const { db, products } = fixtureDb();
  const server = confirm(db, products[0]);
  const incoming: Db = {
    ...server,
    // Crafted client payload attempts to erase server-owned monitoring state.
    stockMonitoring: [],
    stockNotifications: [],
    ledger: [...server.ledger, ledger("issue", products[0].id, -60, "Issue", T1)],
  };
  const merged = JSON.parse(mergeMonitoringOnSave(JSON.stringify(incoming), JSON.stringify(server))) as Db;

  assert.ok(monitoringFor(merged, products[0].id), "server baseline survives client save");
  const alerts = notifications(merged);
  assert.equal(alerts.filter((n) => n.type === "stock_decreased").length, 1);
  assert.equal(alerts.filter((n) => n.type === "low_stock_50").length, 1);
  assert.equal(monitoringFor(merged, products[0].id)?.lastStockQty, 40);
});

test("validation rejects malformed server-owned monitoring sections", () => {
  const { db, products } = fixtureDb();
  const badMonitoring = validateState({ ...db, stockMonitoring: [{ productId: "" }] });
  assert.equal(badMonitoring.ok, false);
  const badAlert = validateState({
    ...db,
    stockNotifications: [{ id: "n1", productId: "p1", type: "unknown", status: "active" }],
  });
  assert.equal(badAlert.ok, false);
  // A notification with valid IDs but missing history would pass the older
  // shape check and then crash reconciliation on the next save.
  const incompleteAlert = validateState({
    ...db,
    stockNotifications: [{ id: "n2", productId: products[0].id, type: "stock_decreased", status: "active" }],
  });
  assert.equal(incompleteAlert.ok, false);

  const confirmed = confirm(db, products[0]);
  const alerted = reconcileStockMonitoring(
    { ...confirmed, ledger: [...confirmed.ledger, ledger("issue", products[0].id, -50, "Issue", T1)] },
    T1,
  );
  assert.equal(validateState(alerted).ok, true, "generated monitoring state must remain valid");
});

test("explicit confirmation persists in PostgreSQL and repeated confirmation does not bump version", async () => {
  const { db, products } = fixtureDb();
  await query("DELETE FROM app_state WHERE id = 1");
  const seeded = await saveState(JSON.stringify(db), null);
  assert.equal(seeded.ok, true);

  const first = await runMonitoringAction(
    (state, actor, at) => confirmInitialStock(state, { productId: products[0].id, qty: 100, actor, canAdjust: true, at }),
    ACTOR,
  );
  assert.equal(first.ok, true, first.ok ? undefined : first.error);
  const firstVersion = first.version;
  assert.equal(typeof firstVersion, "number");

  const loaded = await loadState();
  assert.ok(loaded);
  const persisted = JSON.parse(loaded.json) as Db;
  assert.ok(monitoringFor(persisted, products[0].id));
  assert.equal(monitoringFor(persisted, products[0].id)?.history.length, 1);

  const repeated = await runMonitoringAction(
    (state, actor, at) => confirmInitialStock(state, { productId: products[0].id, qty: 100, actor, canAdjust: true, at }),
    ACTOR,
  );
  assert.equal(repeated.ok, true);
  assert.equal(repeated.version, firstVersion, "idempotent confirmation must not consume a version");
  const afterRepeat = await loadState();
  assert.equal(afterRepeat?.version, firstVersion);
  const persistedRepeat = JSON.parse(afterRepeat!.json) as Db;
  assert.equal(monitoringFor(persistedRepeat, products[0].id)?.history.length, 1);
  assert.equal(persistedRepeat.audit.filter((a) => a.action === "Confirm Initial Stock").length, 1);
});
