/* =========================================================
   PRODUCT STOCK MONITORING (Products only — never assets)

   Pure, DB-agnostic monitoring logic. The authoritative stock
   quantity is always derived from the existing ledger via stockMap();
   this module never stores or computes a second stock total.
   ========================================================= */

import type { Db, LedgerEntry, Product } from "./inventory-ops.ts";
import { EPS, makeId, nowIso, round3, stockMap } from "./inventory-ops.ts";

export const DEFAULT_LOW_STOCK_PERCENT = 50;

export type MonitoringStatus = "Pending Confirmation" | "Monitoring Active";
export type NotificationStatus = "active" | "resolved";

export type BaselineHistoryEntry = {
  at: string;
  by: string;
  byUserId: string;
  action: "Confirmed" | "Corrected";
  previousQty: number | null;
  nextQty: number;
  previousThresholdPercent?: number | null;
  nextThresholdPercent?: number | null;
  reason: string;
};

export type ProductStockMonitoring = {
  productId: string;
  baselineQty: number;
  /** 1-100; defaults to 50 for legacy records. */
  thresholdPercent: number;
  thresholdQty: number;
  status: "Monitoring Active";
  confirmedAt: string;
  confirmedBy: string;
  confirmedByUserId: string;
  lastStockQty: number;
  revision: number;
  history: BaselineHistoryEntry[];
};

export type StockNotificationEvent = {
  at: string;
  by: string;
  previousQty: number;
  currentQty: number;
  deltaQty: number;
  ledgerId: string;
  ref: string;
  note: string;
};

export type StockNotification = {
  id: string;
  productId: string;
  type: "stock_decreased" | "low_stock_50";
  status: NotificationStatus;
  createdAt: string;
  updatedAt: string;
  at: string;
  currentQty: number;
  previousQty: number;
  decreasedBy: number;
  baselineQty: number;
  thresholdQty: number;
  cycle: number;
  ledgerId: string;
  ref: string;
  note: string;
  acknowledgedAt: string;
  acknowledgedBy: string;
  resolvedAt: string;
  history: StockNotificationEvent[];
};

export type MonitoringActor = { id: string; name: string; role: string };

export type MonitoringActionName = "confirm-initial" | "correct-baseline" | "acknowledge" | "resolve";

export type MonitoringResult = { ok: true; db: Db } | { ok: false; error: string };

export function normalizeThresholdPercent(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return DEFAULT_LOW_STOCK_PERCENT;
  const i = Math.round(n);
  if (i < 1 || i > 100) return DEFAULT_LOW_STOCK_PERCENT;
  return i;
}

export function isValidThresholdPercent(value: unknown): value is number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && Number.isInteger(n) && n >= 1 && n <= 100;
}

/** Product-specific threshold trigger quantity. Uses floor so fractional thresholds trigger predictably. */
export function thresholdFor(baselineQty: number, thresholdPercent: number = DEFAULT_LOW_STOCK_PERCENT): number {
  if (!Number.isFinite(baselineQty) || baselineQty <= 0) return 0;
  const pct = normalizeThresholdPercent(thresholdPercent);
  return Math.floor(round3(baselineQty * (pct / 100)) + EPS);
}

export function isValidInitialQty(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1e12;
}

export function normalizeMonitoringRecord(raw: unknown): ProductStockMonitoring | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.productId !== "string" || !r.productId) return null;
  const baselineQty = typeof r.baselineQty === "number" && Number.isFinite(r.baselineQty) ? round3(r.baselineQty) : 0;
  const thresholdPercent = normalizeThresholdPercent(r.thresholdPercent ?? DEFAULT_LOW_STOCK_PERCENT);
  const thresholdQty = thresholdFor(baselineQty, thresholdPercent);
  const history = Array.isArray(r.history) ? r.history.filter((h): h is BaselineHistoryEntry => !!h && typeof h === "object") : [];
  return {
    productId: r.productId,
    baselineQty,
    thresholdPercent,
    thresholdQty,
    status: "Monitoring Active",
    confirmedAt: typeof r.confirmedAt === "string" ? r.confirmedAt : "",
    confirmedBy: typeof r.confirmedBy === "string" ? r.confirmedBy : "",
    confirmedByUserId: typeof r.confirmedByUserId === "string" ? r.confirmedByUserId : "",
    lastStockQty: typeof r.lastStockQty === "number" && Number.isFinite(r.lastStockQty) ? round3(r.lastStockQty) : 0,
    revision: typeof r.revision === "number" && Number.isInteger(r.revision) && r.revision > 0 ? r.revision : 1,
    history: history.map((h) => {
      const hr = h as Record<string, unknown>;
      return {
        at: typeof hr.at === "string" ? hr.at : "",
        by: typeof hr.by === "string" ? hr.by : "",
        byUserId: typeof hr.byUserId === "string" ? hr.byUserId : "",
        action: hr.action === "Corrected" ? "Corrected" : "Confirmed",
        previousQty: typeof hr.previousQty === "number" && Number.isFinite(hr.previousQty) ? hr.previousQty : null,
        nextQty: typeof hr.nextQty === "number" && Number.isFinite(hr.nextQty) ? hr.nextQty : baselineQty,
        previousThresholdPercent: typeof hr.previousThresholdPercent === "number" ? normalizeThresholdPercent(hr.previousThresholdPercent) : (hr.previousThresholdPercent === null ? null : null),
        nextThresholdPercent: typeof hr.nextThresholdPercent === "number" ? normalizeThresholdPercent(hr.nextThresholdPercent) : thresholdPercent,
        reason: typeof hr.reason === "string" ? hr.reason : "",
      } as BaselineHistoryEntry;
    }),
  };
}

export function monitoringRecords(db: Db): ProductStockMonitoring[] {
  return Array.isArray(db.stockMonitoring)
    ? db.stockMonitoring.map((m) => normalizeMonitoringRecord(m)).filter((m): m is ProductStockMonitoring => Boolean(m))
    : [];
}

export function notifications(db: Db): StockNotification[] {
  return Array.isArray(db.stockNotifications) ? db.stockNotifications : [];
}

export function monitoringFor(db: Db, productId: string): ProductStockMonitoring | undefined {
  return monitoringRecords(db).find((m) => m.productId === productId);
}

export function monitoringStatus(db: Db, productId: string): MonitoringStatus {
  return monitoringFor(db, productId) ? "Monitoring Active" : "Pending Confirmation";
}

export function activeNotifications(db: Db): StockNotification[] {
  return notifications(db).filter((n) => n.status === "active");
}

export function unreadNotifications(db: Db): StockNotification[] {
  return activeNotifications(db).filter((n) => !n.acknowledgedAt);
}

export function notificationHistory(db: Db): StockNotification[] {
  return [...notifications(db)].sort((a, b) => b.at.localeCompare(a.at));
}

/**
 * Active products without a confirmed baseline. Zero-stock products are
 * included: monitoring must be explicitly started for every product before
 * any alert is derived for it.
 */
export function pendingConfirmationProducts(db: Db, stock: Record<string, number> = stockMap(db.ledger)): Product[] {
  const confirmed = new Set(monitoringRecords(db).map((m) => m.productId));
  return db.products
    .filter((p) => p.status === "Active" && !confirmed.has(p.id))
    .sort((a, b) => (stock[b.id] ?? 0) - (stock[a.id] ?? 0));
}

/** Total product-specific Receive quantity, shown for review during confirmation. */
export function receivedQuantity(db: Db, productId: string): number {
  return round3(
    db.ledger
      // A cancelled receipt's negative entries take its quantities back out.
      .filter((e) => e.productId === productId && ((e.type === "Receive" && e.qty > 0) || e.type === "Receipt Cancelled"))
      .reduce((sum, e) => sum + e.qty, 0),
  );
}

function latestDecreaseEntry(db: Db, productId: string, delta: number): LedgerEntry | undefined {
  const negatives = db.ledger
    .filter((e) => e.productId === productId && e.qty < 0)
    .sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  return negatives.find((e) => Math.abs(round3(-e.qty) - delta) <= EPS) ?? negatives[0];
}

function eventFromDecrease(
  entry: LedgerEntry | undefined,
  previousQty: number,
  currentQty: number,
  at: string,
): StockNotificationEvent {
  return {
    at,
    by: entry?.by ?? "System",
    previousQty,
    currentQty,
    deltaQty: round3(previousQty - currentQty),
    ledgerId: entry?.id ?? "",
    ref: entry?.ref ?? "",
    note: entry?.note ?? "Stock decrease",
  };
}

function eventFromLowStock(previousQty: number, currentQty: number, at: string, note: string): StockNotificationEvent {
  return { at, by: "Monitoring", previousQty, currentQty, deltaQty: round3(currentQty - previousQty), ledgerId: "", ref: "", note };
}

/**
 * Reconciles all confirmed products against the authoritative ledger.
 * Called inside the same DB transaction as the stock save, so every
 * stock-changing path (receive, issue, damage, return, adjustment,
 reversal, stock take) is covered without a second stock calculation.
 */
export function reconcileStockMonitoring(db: Db, at: string = nowIso()): Db {
  const records = monitoringRecords(db);
  if (records.length === 0) {
    // Still normalize the state shape for installations created before this
    // feature existed; no alerts are ever generated before confirmation.
    if (Array.isArray(db.stockMonitoring) && Array.isArray(db.stockNotifications)) return db;
    return { ...db, stockMonitoring: db.stockMonitoring ?? [], stockNotifications: db.stockNotifications ?? [] };
  }

  const stock = stockMap(db.ledger);
  const currentNotifications = notifications(db).map((n) => ({ ...n, history: [...n.history] }));
  const nextRecords: ProductStockMonitoring[] = [];
  let changed = false;

  for (const record of records) {
    const product = db.products.find((p) => p.id === record.productId);
    if (!product) {
      nextRecords.push(record);
      continue;
    }
    const current = round3(stock[product.id] ?? 0);
    const previous = round3(record.lastStockQty);
    let nextRecord = record;
    let previousForAlerts = previous;

    if (Math.abs(current - previous) > EPS) {
      nextRecord = { ...record, lastStockQty: current };
      changed = true;
      if (current < previous) {
        const delta = round3(previous - current);
        const entry = latestDecreaseEntry(db, product.id, delta);
        const existing = currentNotifications.find(
          (n) => n.productId === product.id && n.type === "stock_decreased" && n.status === "active",
        );
        if (existing) {
          if (!existing.history.some((e) => e.at === at && e.deltaQty === delta && e.currentQty === current)) {
            existing.history = [...existing.history, eventFromDecrease(entry, previous, current, at)];
            changed = true;
          }
          existing.currentQty = current;
          existing.previousQty = previous;
          existing.decreasedBy = delta;
          existing.at = at;
          existing.updatedAt = at;
          existing.ledgerId = entry?.id ?? existing.ledgerId;
          existing.ref = entry?.ref ?? existing.ref;
          existing.note = entry?.note ?? existing.note;
          previousForAlerts = previous;
        } else {
          const cycle = currentNotifications
            .filter((n) => n.productId === product.id && n.type === "stock_decreased")
            .reduce((max, n) => Math.max(max, n.cycle), 0) + 1;
          currentNotifications.push({
            id: makeId("sd"),
            productId: product.id,
            type: "stock_decreased",
            status: "active",
            createdAt: at,
            updatedAt: at,
            at,
            currentQty: current,
            previousQty: previous,
            decreasedBy: delta,
            baselineQty: nextRecord.baselineQty,
            thresholdQty: nextRecord.thresholdQty,
            cycle,
            ledgerId: entry?.id ?? "",
            ref: entry?.ref ?? "",
            note: entry?.note ?? "Stock decrease",
            acknowledgedAt: "",
            acknowledgedBy: "",
            resolvedAt: "",
            history: [eventFromDecrease(entry, previous, current, at)],
          });
          changed = true;
        }
      }
    }
    nextRecords.push(nextRecord);

    // Independent low-stock threshold alert. Threshold is always derived from the
    // confirmed baseline and configured percentage, never from a later stock snapshot.
    const thresholdPercent = normalizeThresholdPercent(nextRecord.thresholdPercent);
    const threshold = thresholdFor(nextRecord.baselineQty, thresholdPercent);
    const activeLow = currentNotifications.find(
      (n) => n.productId === product.id && n.type === "low_stock_50" && n.status === "active",
    );
    if (threshold > 0 && current <= threshold) {
      if (activeLow) {
        if (Math.abs(activeLow.currentQty - current) > EPS) {
          activeLow.history = [...activeLow.history, eventFromLowStock(activeLow.currentQty, current, at, "Stock at or below 50% threshold")];
          activeLow.currentQty = current;
          activeLow.at = at;
          activeLow.updatedAt = at;
          changed = true;
        }
        // Baseline/threshold corrections may change the trigger during an active cycle.
        if (activeLow.baselineQty !== nextRecord.baselineQty || activeLow.thresholdQty !== threshold) {
          activeLow.baselineQty = nextRecord.baselineQty;
          activeLow.thresholdQty = threshold;
          changed = true;
        }
      } else {
        const cycle = currentNotifications
          .filter((n) => n.productId === product.id && n.type === "low_stock_50")
          .reduce((max, n) => Math.max(max, n.cycle), 0) + 1;
        currentNotifications.push({
          id: makeId("ls"),
          productId: product.id,
          type: "low_stock_50",
          status: "active",
          createdAt: at,
          updatedAt: at,
          at,
          currentQty: current,
          previousQty: previousForAlerts,
          decreasedBy: 0,
          baselineQty: nextRecord.baselineQty,
          thresholdQty: threshold,
          cycle,
          ledgerId: "",
          ref: "",
          note: `Current stock reached ${current}, at or below the confirmed ${thresholdPercent}% threshold ${threshold}.`,
          acknowledgedAt: "",
          acknowledgedBy: "",
          resolvedAt: "",
          history: [eventFromLowStock(previousForAlerts, current, at, `${thresholdPercent}% threshold reached`)],
        });
        changed = true;
      }
    } else if (activeLow) {
      activeLow.status = "resolved";
      activeLow.resolvedAt = at;
      activeLow.updatedAt = at;
      activeLow.history = [...activeLow.history, eventFromLowStock(activeLow.currentQty, current, at, "Resolved: stock replenished above threshold")];
      changed = true;
    }

    // Level 1: stock below baseline must have an active decrease alert, even when
    // baseline was corrected upward without a new stock movement.
    if (current < nextRecord.baselineQty - EPS) {
      const activeDecrease = currentNotifications.find(
        (n) => n.productId === product.id && n.type === "stock_decreased" && n.status === "active",
      );
      if (activeDecrease) {
        if (Math.abs(activeDecrease.currentQty - current) > EPS) {
          activeDecrease.history = [...activeDecrease.history, eventFromLowStock(activeDecrease.currentQty, current, at, "Stock below confirmed baseline")];
          activeDecrease.currentQty = current;
          activeDecrease.at = at;
          activeDecrease.updatedAt = at;
          changed = true;
        }
        if (activeDecrease.baselineQty !== nextRecord.baselineQty || activeDecrease.thresholdQty !== nextRecord.thresholdQty) {
          activeDecrease.baselineQty = nextRecord.baselineQty;
          activeDecrease.thresholdQty = nextRecord.thresholdQty;
          changed = true;
        }
      } else {
        const cycle = currentNotifications
          .filter((n) => n.productId === product.id && n.type === "stock_decreased")
          .reduce((max, n) => Math.max(max, n.cycle), 0) + 1;
        currentNotifications.push({
          id: makeId("sd"),
          productId: product.id,
          type: "stock_decreased",
          status: "active",
          createdAt: at,
          updatedAt: at,
          at,
          currentQty: current,
          previousQty: round3(record.lastStockQty),
          decreasedBy: Math.max(0, round3(nextRecord.baselineQty - current)),
          baselineQty: nextRecord.baselineQty,
          thresholdQty: thresholdFor(nextRecord.baselineQty, normalizeThresholdPercent(nextRecord.thresholdPercent)),
          cycle,
          ledgerId: "",
          ref: "",
          note: "Stock below confirmed baseline",
          acknowledgedAt: "",
          acknowledgedBy: "",
          resolvedAt: "",
          history: [eventFromLowStock(round3(record.lastStockQty), current, at, "Stock below confirmed baseline")],
        });
        changed = true;
      }
    } else {
      // Both alert levels resolve only when stock returns to baseline or above.
      for (const n of currentNotifications) {
        if (n.productId !== product.id || n.status !== "active") continue;
        if (n.type !== "stock_decreased" && n.type !== "low_stock_50") continue;
        n.status = "resolved";
        n.resolvedAt = at;
        n.updatedAt = at;
        n.history = [...n.history, eventFromLowStock(n.currentQty, current, at, "Resolved: stock returned to baseline")];
        n.currentQty = current;
        changed = true;
      }
    }
  }

  if (!changed) return db;
  return { ...db, stockMonitoring: nextRecords, stockNotifications: currentNotifications };
}

function rolePerm(db: Db, role: string, perm: string): boolean {
  if (role === "Super Admin") return true;
  const perms = (db.perms as unknown as Record<string, unknown> | undefined)?.[role];
  return Array.isArray(perms) && perms.includes(perm);
}

export function canConfirmInitialStock(db: Db, role: string): boolean {
  return rolePerm(db, role, "stock.receive");
}

export function canCorrectBaseline(db: Db, role: string): boolean {
  return rolePerm(db, role, "product.manage");
}

export function canApproveAdjustment(db: Db, role: string): boolean {
  return rolePerm(db, role, "approve");
}

export function canAcknowledgeAlert(db: Db, role: string): boolean {
  return (
    rolePerm(db, role, "stock.receive") ||
    rolePerm(db, role, "stock.issue") ||
    rolePerm(db, role, "stock.adjust") ||
    rolePerm(db, role, "product.manage")
  );
}

function auditEntry(actor: MonitoringActor, at: string, action: string, detail: string) {
  return {
    id: makeId("a"),
    at,
    userId: actor.id,
    userName: actor.name,
    role: actor.role,
    module: "Stock Monitoring",
    action,
    detail,
  };
}

/**
 * Explicit initial-stock confirmation. A quantity that differs from the
 * authoritative stock is recorded as an authorized Adjustment ledger entry
 * (the existing inventory transaction system), never as a silent baseline
 * overwrite. Idempotent for repeated confirmation of the same product.
 */
export function confirmInitialStock(
  db: Db,
  input: { productId: string; qty: number; thresholdPercent?: number; actor: MonitoringActor; canAdjust: boolean; at?: string },
): MonitoringResult {
  const at = input.at ?? nowIso();
  const product = db.products.find((p) => p.id === input.productId);
  if (!product) return { ok: false, error: "Product not found." };
  if (!isValidInitialQty(input.qty)) return { ok: false, error: "Enter a valid non-negative initial stock quantity." };
  if (input.qty <= 0) return { ok: false, error: "A baseline of 0 cannot be monitored (alerts are a percentage of the baseline). Add stock through Receiving first." };

  const existing = monitoringFor(db, product.id);
  if (existing) {
    if (Math.abs(existing.baselineQty - input.qty) <= EPS) return { ok: true, db };
    return { ok: false, error: "This product already has a confirmed baseline. Use Baseline correction instead." };
  }

  const stock = stockMap(db.ledger);
  const current = round3(stock[product.id] ?? 0);
  const qty = round3(input.qty);
  let next: Db = db;
  if (Math.abs(current - qty) > EPS) {
    if (!input.canAdjust) {
      return { ok: false, error: "Quantity differs from current stock. Correct the receipt first or ask an authorized user to adjust stock." };
    }
    const diff = round3(qty - current);
    const kind = diff > 0 ? "Increase" : "Decrease";
    const ref = `SMC-${at.slice(0, 10)}-${makeId("c").slice(-6).toUpperCase()}`;
    next = {
      ...next,
      adjustments: [
        ...next.adjustments,
        {
          id: makeId("adj"),
          no: ref,
          date: at.slice(0, 10),
          productId: product.id,
          kind,
          qty: Math.abs(diff),
          reason: `Initial stock confirmation correction (was ${current}, confirmed ${qty})`,
          by: input.actor.name,
          status: "Applied",
        },
      ],
      ledger: [
        ...next.ledger,
        {
          id: makeId("l"),
          at,
          date: at.slice(0, 10),
          productId: product.id,
          type: "Adjustment",
          qty: diff,
          ref,
          party: "Initial stock confirmation",
          by: input.actor.name,
          note: `Baseline confirmation correction: ${current} → ${qty}`,
        },
      ],
    };
  }

  const thresholdPercent = normalizeThresholdPercent(input.thresholdPercent);
  const record: ProductStockMonitoring = {
    productId: product.id,
    baselineQty: qty,
    thresholdPercent,
    thresholdQty: thresholdFor(qty, thresholdPercent),
    status: "Monitoring Active",
    confirmedAt: at,
    confirmedBy: input.actor.name,
    confirmedByUserId: input.actor.id,
    lastStockQty: qty,
    revision: 1,
    history: [{ at, by: input.actor.name, byUserId: input.actor.id, action: "Confirmed", previousQty: null, nextQty: qty, previousThresholdPercent: null, nextThresholdPercent: thresholdPercent, reason: "Initial stock confirmed" }],
  };
  next = {
    ...next,
    stockMonitoring: [...monitoringRecords(next), record],
    audit: [...next.audit, auditEntry(input.actor, at, "Confirm Initial Stock", `${product.name}: baseline ${qty} ${product.baseUnit}; ${thresholdPercent}% threshold ${record.thresholdQty}`)],
  };
  return { ok: true, db: reconcileStockMonitoring(next, at) };
}

/** Controlled, audited baseline correction. Current stock is never changed here. */
export function correctBaseline(
  db: Db,
  input: { productId: string; qty: number; thresholdPercent?: number; reason: string; actor: MonitoringActor; at?: string },
): MonitoringResult {
  const at = input.at ?? nowIso();
  const product = db.products.find((p) => p.id === input.productId);
  if (!product) return { ok: false, error: "Product not found." };
  const existing = monitoringFor(db, product.id);
  if (!existing) return { ok: false, error: "Confirm initial stock before correcting the baseline." };
  if (!isValidInitialQty(input.qty)) return { ok: false, error: "Enter a valid non-negative baseline quantity." };
  if (input.qty <= 0) return { ok: false, error: "A baseline of 0 cannot be monitored (alerts are a percentage of the baseline). Add stock through Receiving first." };
  const reason = input.reason.trim();
  if (!reason) return { ok: false, error: "A correction reason is required." };
  const qty = round3(input.qty);
  const thresholdPercent = normalizeThresholdPercent(input.thresholdPercent ?? existing.thresholdPercent);
  if (Math.abs(existing.baselineQty - qty) <= EPS && normalizeThresholdPercent(existing.thresholdPercent) === thresholdPercent) return { ok: true, db };

  const updated: ProductStockMonitoring = {
    ...existing,
    baselineQty: qty,
    thresholdPercent,
    thresholdQty: thresholdFor(qty, thresholdPercent),
    revision: existing.revision + 1,
    history: [
      ...existing.history,
      { at, by: input.actor.name, byUserId: input.actor.id, action: "Corrected", previousQty: existing.baselineQty, nextQty: qty, previousThresholdPercent: normalizeThresholdPercent(existing.thresholdPercent), nextThresholdPercent: thresholdPercent, reason },
    ],
  };
  const next: Db = {
    ...db,
    stockMonitoring: monitoringRecords(db).map((m) => (m.productId === product.id ? updated : m)),
    audit: [...db.audit, auditEntry(input.actor, at, "Correct Baseline", `${product.name}: baseline ${existing.baselineQty} -> ${qty}; threshold ${normalizeThresholdPercent(existing.thresholdPercent)}% -> ${thresholdPercent}% (${updated.thresholdQty}); ${reason}`)],
  };
  return { ok: true, db: reconcileStockMonitoring(next, at) };
}

/** Acknowledgment keeps the notification and its full history in place. */
export function acknowledgeNotification(
  db: Db,
  input: { notificationId: string; actor: MonitoringActor; at?: string },
): MonitoringResult {
  const at = input.at ?? nowIso();
  const target = notifications(db).find((n) => n.id === input.notificationId);
  if (!target) return { ok: false, error: "Notification not found." };
  if (target.acknowledgedAt) return { ok: true, db };
  const product = db.products.find((p) => p.id === target.productId);
  const next: Db = {
    ...db,
    stockNotifications: notifications(db).map((n) =>
      n.id === target.id ? { ...n, acknowledgedAt: at, acknowledgedBy: input.actor.name, updatedAt: at } : n,
    ),
    audit: [
      ...db.audit,
      auditEntry(input.actor, at, "Acknowledge Alert", `${product?.name ?? target.productId}: ${target.type}`),
    ],
  };
  return { ok: true, db: next };
}

/**
 * Explicit lifecycle close. Resolving never deletes a notification: the full
 * event history remains available in the notification center. If the 50%
 * condition is still true on the next authoritative save, a new cycle is
 * created, so a manual close cannot hide an ongoing threshold breach.
 */
export function resolveNotification(
  db: Db,
  input: { notificationId: string; actor: MonitoringActor; at?: string },
): MonitoringResult {
  const at = input.at ?? nowIso();
  const target = notifications(db).find((n) => n.id === input.notificationId);
  if (!target) return { ok: false, error: "Notification not found." };
  if (target.status === "resolved") return { ok: true, db };
  const record = monitoringFor(db, target.productId);
  const current = round3(stockMap(db.ledger)[target.productId] ?? 0);
  if (record) {
    const threshold = thresholdFor(record.baselineQty, record.thresholdPercent ?? 50);
    const stillActive = target.type === "stock_decreased" ? current < record.baselineQty - EPS : current <= threshold + EPS;
    if (stillActive) {
      return { ok: false, error: "Active stock alerts cannot be resolved while the alert condition is still true. Replenish stock to baseline to resolve." };
    }
  }
  const product = db.products.find((p) => p.id === target.productId);
  const next: Db = {
    ...db,
    stockNotifications: notifications(db).map((n) =>
      n.id === target.id
        ? {
            ...n,
            status: "resolved",
            resolvedAt: at,
            updatedAt: at,
            acknowledgedAt: n.acknowledgedAt || at,
            acknowledgedBy: n.acknowledgedBy || input.actor.name,
            history: [
              ...n.history,
              eventFromLowStock(n.currentQty, current, at, `Resolved by ${input.actor.name}`),
            ],
          }
        : n,
    ),
    audit: [
      ...db.audit,
      auditEntry(input.actor, at, "Resolve Alert", `${product?.name ?? target.productId}: ${target.type}`),
    ],
  };
  return { ok: true, db: next };
}
