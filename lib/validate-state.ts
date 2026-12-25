/**
 * Server-side validation of the app state payload.
 * The client also validates, but the server must never trust it.
 */

import { loginKey } from "./account-identity.ts";

export type ValidationResult = { ok: true } | { ok: false; error: string };

const MAX_STATE_BYTES = 10 * 1024 * 1024; // 10 MB — protects the DB from oversized payloads

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const ARRAY_KEYS = [
  "users", "companies", "departments", "employees", "vendors", "products",
  "receipts", "issues", "returns", "adjustments", "damages", "assets",
  "ledger", "approvals", "audit",
] as const;

const OBJECT_KEYS = ["perms", "counters", "settings"] as const;

const ROLES = new Set(["Super Admin", "Sub Admin", "Manager", "Receptionist"]);

const DOC_SECTIONS = ["receipts", "issues", "returns", "adjustments", "damages"] as const;
const STATUS_BY_SECTION: Partial<Record<(typeof DOC_SECTIONS)[number], Set<string>>> = {
  receipts: new Set(["Pending Approval", "Received", "Rejected", "Cancelled"]),
  issues: new Set(["Pending Approval", "Awaiting Acknowledgement", "Completed", "Rejected", "Reversed"]),
  returns: new Set(["Pending Approval", "Pending Inspection", "Completed", "Returned to Vendor", "Credited", "Rejected"]),
  adjustments: new Set(["Pending Approval", "Applied", "Rejected"]),
};

const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/** Document quantities/values are stock effects: negative values are corruption. */
function badNonNegative(label: string, value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return `${label} must be a non-negative number.`;
  }
  return null;
}

export function validateState(raw: unknown): ValidationResult {
  if (!isObj(raw)) return { ok: false, error: "State must be an object." };

  for (const key of ARRAY_KEYS) {
    if (!Array.isArray(raw[key])) return { ok: false, error: `Missing or invalid section: ${key}` };
  }
  for (const key of OBJECT_KEYS) {
    if (!isObj(raw[key])) return { ok: false, error: `Missing or invalid section: ${key}` };
  }

  const users = raw.users as Record<string, unknown>[];
  if (users.length === 0) return { ok: false, error: "At least one user is required." };

  const seenIds = new Set<string>();
  const seenUsernames = new Set<string>();
  const seenEmails = new Set<string>();
  let activeSuperAdmins = 0;
  for (const u of users) {
    if (!isObj(u)) return { ok: false, error: "Every user must be an object." };
    if (typeof u.id !== "string" || !u.id) return { ok: false, error: "Every user needs a non-empty id." };
    if (seenIds.has(u.id)) return { ok: false, error: `Duplicate user id: ${u.id}` };
    seenIds.add(u.id);
    if (typeof u.name !== "string" || !u.name.trim()) return { ok: false, error: "Every user needs a name." };
    if (typeof u.role !== "string" || !ROLES.has(u.role)) {
      return { ok: false, error: `Invalid role for user ${u.name}: ${String(u.role)}` };
    }
    if (typeof u.active !== "boolean") return { ok: false, error: `User ${u.name} needs an active flag.` };
    if (u.role === "Super Admin" && u.active) activeSuperAdmins += 1;

    // Legacy accounts may lack these fields; newly created accounts always
    // have them. When present they must be globally unique and case-insensitive.
    if (typeof u.username === "string" && u.username.trim()) {
      const key = loginKey(u.username);
      if (seenUsernames.has(key)) return { ok: false, error: `Duplicate username: ${u.username}` };
      seenUsernames.add(key);
    }
    if (typeof u.email === "string" && u.email.trim()) {
      const key = loginKey(u.email);
      if (seenEmails.has(key)) return { ok: false, error: `Duplicate email: ${u.email}` };
      seenEmails.add(key);
    }
  }
  if (activeSuperAdmins < 1) {
    return { ok: false, error: "At least one active Super Admin is required." };
  }

  // The ledger is the source of truth for stock — it must be an array of valid entries.
  const productIds = new Set(
    (raw.products as Record<string, unknown>[])
      .map((p) => (isObj(p) && typeof p.id === "string" ? p.id : ""))
      .filter(Boolean),
  );
  // Product master data: required identity, unique codes, no negative numbers.
  const productCodes = new Set<string>();
  for (const p of raw.products as Record<string, unknown>[]) {
    if (!isObj(p) || !nonEmpty(p.id) || !nonEmpty(p.code) || !nonEmpty(p.name)) {
      return { ok: false, error: "Every product needs an id, a code and a name." };
    }
    const code = (p.code as string).trim().toLowerCase();
    // A deleted (never-used) product frees its code for re-use.
    if (!nonEmpty(p.removedAt)) {
      if (productCodes.has(code)) return { ok: false, error: `Duplicate product code: ${String(p.code)}` };
      productCodes.add(code);
    }
    for (const key of ["packSize", "unitWeightKg", "minStock", "midStock", "unitCost"] as const) {
      const err = badNonNegative(`Product ${String(p.code)} ${key}`, p[key]);
      if (err) return { ok: false, error: err };
    }
  }

  const LEDGER_TYPES = new Set([
    "Opening", "Receive", "Issue", "Employee Return", "Vendor Return",
    "Adjustment", "Damage", "Loss", "Reversal", "Receipt Cancelled",
  ]);
  const ledger = raw.ledger as Record<string, unknown>[];
  const seenLedgerIds = new Set<string>();
  for (const e of ledger) {
    if (!isObj(e)) return { ok: false, error: "Every ledger entry must be an object." };
    for (const key of ["id", "productId", "type", "date", "ref"] as const) {
      if (typeof e[key] !== "string" || !e[key]) {
        return { ok: false, error: `Every ledger entry needs a non-empty ${key}.` };
      }
    }
    if (seenLedgerIds.has(e.id as string)) return { ok: false, error: `Duplicate ledger id: ${String(e.id)}` };
    seenLedgerIds.add(e.id as string);
    if (!LEDGER_TYPES.has(e.type as string)) {
      return { ok: false, error: `Invalid ledger type: ${String(e.type)}` };
    }
    if (productIds.size > 0 && !productIds.has(e.productId as string)) {
      return { ok: false, error: `Ledger entry references an unknown product: ${String(e.productId)}` };
    }
    if (typeof e.qty !== "number" || !Number.isFinite(e.qty)) {
      return { ok: false, error: "Every ledger entry needs a numeric qty." };
    }
  }

  const vendorIds = new Set(
    (raw.vendors as Record<string, unknown>[])
      .map((v) => (isObj(v) && typeof v.id === "string" ? v.id : ""))
      .filter(Boolean),
  );
  const employeeIds = new Set(
    (raw.employees as Record<string, unknown>[])
      .map((e) => (isObj(e) && typeof e.id === "string" ? e.id : ""))
      .filter(Boolean),
  );
  // Employee IDs identify people on documents and clearance forms: they must be unique.
  const employeeCodes = new Set<string>();
  for (const e of raw.employees as Record<string, unknown>[]) {
    if (!isObj(e) || !nonEmpty(e.empId)) continue;
    const code = (e.empId as string).trim().toLowerCase();
    if (employeeCodes.has(code)) return { ok: false, error: `Duplicate employee ID: ${String(e.empId)}` };
    employeeCodes.add(code);
  }

  /** Empty/optional references are allowed on legacy documents; broken links
   *  are only rejected when the corresponding master-data section is populated. */
  const refError = (kind: "product" | "vendor" | "employee", id: unknown, where: string): string | null => {
    if (!nonEmpty(id)) return null;
    const known = kind === "product" ? productIds : kind === "vendor" ? vendorIds : employeeIds;
    if (known.size === 0) return null;
    return known.has(id) ? null : `${where} references an unknown ${kind}: ${id}`;
  };

  for (const section of DOC_SECTIONS) {
    const seenNos = new Set<string>();
    for (const doc of raw[section] as Record<string, unknown>[]) {
      if (!isObj(doc)) return { ok: false, error: `Every ${section} entry must be an object.` };

      if (nonEmpty(doc.no)) {
        const no = doc.no.trim().toLowerCase();
        if (seenNos.has(no)) return { ok: false, error: `Duplicate document number in ${section}: ${doc.no}` };
        seenNos.add(no);
      }
      const statuses = STATUS_BY_SECTION[section];
      const where = `${section} ${String(doc.no ?? doc.id ?? "")}`.trim();
      if (statuses && doc.status !== undefined && !statuses.has(String(doc.status))) {
        return { ok: false, error: `Invalid status in ${where}: ${String(doc.status)}` };
      }

      const check = (label: string, value: unknown): ValidationResult | null => {
        const err = badNonNegative(`${where} ${label}`, value);
        return err ? { ok: false, error: err } : null;
      };
      const ref = (kind: "product" | "vendor" | "employee", id: unknown): ValidationResult | null => {
        const err = refError(kind, id, where);
        return err ? { ok: false, error: err } : null;
      };

      if (section === "adjustments" || section === "damages") {
        for (const r of [ref("product", doc.productId), check("qty", doc.qty), check("value", doc.value)]) {
          if (r) return r;
        }
      }
      if (section === "receipts" || section === "returns") {
        const r = ref("vendor", doc.vendorId);
        if (r) return r;
      }
      if (section === "issues" || section === "returns") {
        const r = ref("employee", doc.employeeId);
        if (r) return r;
      }
      if (section === "returns") {
        const r = check("creditAmount", doc.creditAmount);
        if (r) return r;
      }

      if (Array.isArray(doc.lines)) {
        for (const line of doc.lines) {
          if (!isObj(line)) return { ok: false, error: `Every line in ${where} must be an object.` };
          const checks: (ValidationResult | null)[] = [ref("product", line.productId)];
          if (section === "receipts") checks.push(check("line qty", line.qty), check("unitPrice", line.unitPrice));
          if (section === "issues") checks.push(check("line qty", line.qty), check("returnedQty", line.returnedQty), check("lostQty", line.lostQty), check("unitCost", line.unitCost));
          if (section === "returns") checks.push(check("line qty", line.qty));
          for (const r of checks) if (r) return r;
          if (Array.isArray(line.alloc)) {
            for (const alloc of line.alloc) {
              if (!isObj(alloc)) return { ok: false, error: `Every allocation in ${where} must be an object.` };
              const r = check("allocation qty", alloc.qty);
              if (r) return r;
            }
          }
        }
      }
    }
  }

  // Fixed assets are authoritative state, not the compatibility-only
  // normalized tables. Validate their identity, lifecycle and inline history so
  // a crafted PUT cannot replace an audited asset with an impossible state.
  const ASSET_STATUSES = new Set(["In Store", "Assigned", "Under Repair", "Disposed", "Lost"]);
  const ASSET_HOLDERS = new Set(["None", "Employee", "Department", "Person"]);
  const seenAssetIds = new Set<string>();
  const seenAssetTags = new Set<string>();
  const seenAssetSerials = new Set<string>();
  for (const a of raw.assets as Record<string, unknown>[]) {
    if (!isObj(a)) return { ok: false, error: "Every asset must be an object." };
    if (!nonEmpty(a.id)) return { ok: false, error: "Every asset needs a non-empty id." };
    if (seenAssetIds.has(a.id as string)) return { ok: false, error: `Duplicate asset id: ${a.id}` };
    seenAssetIds.add(a.id as string);
    if (!nonEmpty(a.tag)) return { ok: false, error: `Asset ${a.id} needs a tag.` };
    const tag = (a.tag as string).trim().toLowerCase();
    if (seenAssetTags.has(tag)) return { ok: false, error: `Duplicate asset tag: ${a.tag}` };
    seenAssetTags.add(tag);
    if (!nonEmpty(a.name)) return { ok: false, error: `Asset ${a.tag} needs a name.` };
    if (!ASSET_STATUSES.has(String(a.status))) return { ok: false, error: `Invalid asset status: ${String(a.status)}` };
    if (!ASSET_HOLDERS.has(String(a.holderType))) return { ok: false, error: `Invalid asset holder type: ${String(a.holderType)}` };
    if (a.holderType === "Person" && !nonEmpty(a.holderName)) return { ok: false, error: `Asset ${a.tag} is assigned to a person without a name.` };
    if (!nonEmpty(a.condition)) return { ok: false, error: `Asset ${a.tag} needs a condition.` };
    const costError = badNonNegative(`asset ${a.tag} cost`, a.cost);
    if (costError) return { ok: false, error: costError };
    // A deleted (mistaken) unit frees its asset code for re-use.
    if (nonEmpty(a.serial) && !nonEmpty(a.removedAt)) {
      const serial = (a.serial as string).trim().toLowerCase();
      if (seenAssetSerials.has(serial)) return { ok: false, error: `Asset code ${a.serial} is used by more than one asset.` };
      seenAssetSerials.add(serial);
    }
    if (a.discrepancy !== undefined && typeof a.discrepancy !== "boolean") {
      return { ok: false, error: `Invalid discrepancy flag on asset ${a.tag}.` };
    }
    if (a.verification !== undefined) {
      if (!isObj(a.verification) || !nonEmpty(a.verification.at) || !nonEmpty(a.verification.by)) {
        return { ok: false, error: `Invalid verification record on asset ${a.tag}.` };
      }
      if (a.verification.result !== "Matched" && a.verification.result !== "Discrepancy") {
        return { ok: false, error: `Invalid verification result on asset ${a.tag}.` };
      }
      if (typeof a.verification.note !== "string") {
        return { ok: false, error: `Invalid verification note on asset ${a.tag}.` };
      }
    }
    if (!Array.isArray(a.history)) return { ok: false, error: `Asset ${a.tag} needs a history array.` };
    for (const h of a.history as Record<string, unknown>[]) {
      if (!isObj(h) || !nonEmpty(h.date) || !nonEmpty(h.action) || typeof h.by !== "string" ||
          typeof h.note !== "string" || typeof h.employeeId !== "string") {
        return { ok: false, error: `Invalid history entry on asset ${a.tag}.` };
      }
      if (h.discrepancy !== undefined && typeof h.discrepancy !== "boolean") {
        return { ok: false, error: `Invalid history discrepancy flag on asset ${a.tag}.` };
      }
    }
  }

  const seenAuditIds = new Set<string>();
  for (const a of raw.audit as Record<string, unknown>[]) {
    if (!isObj(a)) return { ok: false, error: "Every audit entry must be an object." };
    if (nonEmpty(a.id)) {
      if (seenAuditIds.has(a.id)) return { ok: false, error: `Duplicate audit id: ${a.id}` };
      seenAuditIds.add(a.id);
    }
  }

  // Stock monitoring sections are server-owned. They are optional for legacy
  // state but must be well-formed when present (restore/backup paths included).
  // Full shape validation prevents a crafted backup from crashing reconciliation.
  const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  const nonNegative = (v: unknown): v is number => finite(v) && v >= 0;
  const validEvent = (e: unknown): boolean =>
    isObj(e) && nonEmpty(e.at) && typeof e.by === "string" && finite(e.previousQty) &&
    finite(e.currentQty) && finite(e.deltaQty) && typeof e.ledgerId === "string" &&
    typeof e.ref === "string" && typeof e.note === "string";

  if (raw.stockMonitoring !== undefined) {
    if (!Array.isArray(raw.stockMonitoring)) return { ok: false, error: "Invalid stock monitoring section." };
    const seen = new Set<string>();
    for (const m of raw.stockMonitoring as Record<string, unknown>[]) {
      if (!isObj(m) || !nonEmpty(m.productId)) return { ok: false, error: "Invalid stock monitoring record." };
      if (seen.has(m.productId)) return { ok: false, error: `Duplicate stock monitoring record: ${m.productId}` };
      seen.add(m.productId);
      const pct = m.thresholdPercent === undefined ? 50 : m.thresholdPercent;
      if (!Number.isInteger(pct) || (pct as number) < 1 || (pct as number) > 100) return { ok: false, error: "Invalid monitoring threshold percentage." };
      if (!nonNegative(m.baselineQty) || !nonNegative(m.thresholdQty) || !finite(m.lastStockQty)) {
        return { ok: false, error: "Invalid monitoring quantities." };
      }
      if (m.status !== "Monitoring Active" || !nonEmpty(m.confirmedAt) || !nonEmpty(m.confirmedBy) || !nonEmpty(m.confirmedByUserId)) {
        return { ok: false, error: "Invalid monitoring confirmation." };
      }
      if (!Number.isInteger(m.revision) || (m.revision as number) < 1) return { ok: false, error: "Invalid monitoring revision." };
      if (!Array.isArray(m.history)) return { ok: false, error: "Invalid monitoring history." };
      for (const h of m.history as Record<string, unknown>[]) {
        if (!isObj(h) || !nonEmpty(h.at) || !nonEmpty(h.by) || !nonEmpty(h.byUserId)) {
          return { ok: false, error: "Invalid monitoring history entry." };
        }
        if (h.action !== "Confirmed" && h.action !== "Corrected") return { ok: false, error: "Invalid monitoring history action." };
        if (!(h.previousQty === null || finite(h.previousQty)) || !finite(h.nextQty) || typeof h.reason !== "string") {
          return { ok: false, error: "Invalid monitoring history quantities." };
        }
        if (h.previousThresholdPercent !== undefined && h.previousThresholdPercent !== null && (!Number.isInteger(h.previousThresholdPercent) || (h.previousThresholdPercent as number) < 1 || (h.previousThresholdPercent as number) > 100)) {
          return { ok: false, error: "Invalid monitoring history threshold percentage." };
        }
        if (h.nextThresholdPercent !== undefined && h.nextThresholdPercent !== null && (!Number.isInteger(h.nextThresholdPercent) || (h.nextThresholdPercent as number) < 1 || (h.nextThresholdPercent as number) > 100)) {
          return { ok: false, error: "Invalid monitoring history threshold percentage." };
        }
      }
    }
  }
  if (raw.stockNotifications !== undefined) {
    if (!Array.isArray(raw.stockNotifications)) return { ok: false, error: "Invalid stock notifications section." };
    const seen = new Set<string>();
    for (const n of raw.stockNotifications as Record<string, unknown>[]) {
      if (!isObj(n) || !nonEmpty(n.id) || !nonEmpty(n.productId)) return { ok: false, error: "Invalid stock notification." };
      if (seen.has(n.id)) return { ok: false, error: `Duplicate stock notification id: ${n.id}` };
      seen.add(n.id);
      if (n.type !== "stock_decreased" && n.type !== "low_stock_50") return { ok: false, error: "Invalid stock notification type." };
      if (n.status !== "active" && n.status !== "resolved") return { ok: false, error: "Invalid stock notification status." };
      if (!nonEmpty(n.createdAt) || !nonEmpty(n.updatedAt) || !nonEmpty(n.at)) {
        return { ok: false, error: "Invalid stock notification timestamp." };
      }
      if (![n.currentQty, n.previousQty, n.decreasedBy, n.baselineQty, n.thresholdQty].every(finite)) {
        return { ok: false, error: "Invalid stock notification quantities." };
      }
      if (!Number.isInteger(n.cycle) || (n.cycle as number) < 1) return { ok: false, error: "Invalid stock notification cycle." };
      if (typeof n.ledgerId !== "string" || typeof n.ref !== "string" || typeof n.note !== "string" ||
          typeof n.acknowledgedAt !== "string" || typeof n.acknowledgedBy !== "string" || typeof n.resolvedAt !== "string") {
        return { ok: false, error: "Invalid stock notification metadata." };
      }
      if (!Array.isArray(n.history) || !(n.history as unknown[]).every(validEvent)) {
        return { ok: false, error: "Invalid stock notification history." };
      }
    }
  }

  const counters = raw.counters as Record<string, unknown>;
  for (const [key, value] of Object.entries(counters)) {
    if (!Number.isInteger(value) || (value as number) < 0) {
      return { ok: false, error: `Counter ${key} must be a non-negative integer.` };
    }
  }

  const bytes = Buffer.byteLength(JSON.stringify(raw), "utf8");
  if (bytes > MAX_STATE_BYTES) {
    return { ok: false, error: `State is too large (${Math.round(bytes / 1024 / 1024)} MB). Max is 10 MB — move large attachments out of the state.` };
  }

  return { ok: true };
}
