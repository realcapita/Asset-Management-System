import fs from "node:fs";
import { NextResponse } from "next/server";
import { loadState, saveState, saveStateWithAttachmentMetadata, readUsers } from "../../../lib/db-runtime";
import { stateHasActiveUsers } from "../../../lib/setup";
import { checkPasswordPolicy, sessionUser, setPassword } from "../../../lib/auth";
import { validateState } from "../../../lib/validate-state";
import { validateOrgChanges } from "../../../lib/org-rules";
import { wipeAllUploadFiles } from "../../../lib/file-storage";
import { REQUEST_BODY_LIMITS, readJsonBody, requestOriginIsTrusted } from "../../../lib/request-guard";
import { mergeMonitoringOnSave } from "../../../lib/stock-monitoring-store";
import { reconcileStockMonitoring } from "../../../lib/stock-monitoring";

const reply = (data: unknown, status = 200) => NextResponse.json(data, { status });

/** Reads the `action` query param shared by GET/POST/PUT on this route. */
function actionOf(req: Request): string {
  return new URL(req.url).searchParams.get("action") ?? "";
}

/* ---- GET: /api/db  OR  /api/db?action=session|users|table ---- */

/**
 * Phase 2.8 — read authorization for the complete application state.
 *
 * `GET /api/db` returns the ENTIRE state blob: employee names/phones/emails,
 * vendor contacts, unit costs, the ledger, approvals, and the full audit
 * history. Every legitimate caller is already authenticated (AuthGate
 * bootstrap, the useApp 8 s poll, the save flow), so this endpoint requires a
 * valid active session and returns 401 BEFORE loadState() is ever called.
 *
 * `action=session` intentionally stays PUBLIC for bootstrap only. Account
 * listings are never public: they enable enumeration and are not required for
 * identifier-based login.
 */
async function authorizeStateReader(): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const me = await sessionUser();
  if (!me) return { ok: false, status: 401, error: "Sign in required." };
  return { ok: true };
}

/**
 * Phase 2.13 — checks whether a role has the audit.view permission, derived
 * from the server-side permission configuration stored in the state blob.
 * Super Admin always has audit.view. Client-supplied role/permission data is
 * never trusted; the role comes from the authenticated session and the perms
 * come from the persisted state.
 */
function canAuditView(role: string, stateJson: string): boolean {
  if (role === "Super Admin") return true;
  let parsed: { perms?: Record<string, string[]> };
  try {
    parsed = JSON.parse(stateJson);
  } catch {
    return false;
  }
  const rolePerms = parsed?.perms?.[role];
  return Array.isArray(rolePerms) && rolePerms.includes("audit.view");
}

/**
 * Phase 2.13 — returns the state JSON with the audit array emptied, for
 * callers who are authenticated but lack audit.view. The state structure is
 * preserved; only the audit array is replaced with an empty array.
 */
function redactAudit(stateJson: string): string {
  let parsed: { audit?: unknown };
  try {
    parsed = JSON.parse(stateJson);
  } catch {
    return stateJson;
  }
  if (parsed.audit !== undefined) {
    parsed.audit = [];
  }
  return JSON.stringify(parsed);
}

/**
 * Phase 2.12 — checks whether a role has a given permission, derived from
 * the server-side permission configuration already parsed from the state
 * blob. Super Admin always has every permission. Missing/malformed config
 * fails closed (returns false).
 */
function roleHasPerm(parsed: { perms?: Record<string, string[]> }, role: string, perm: string): boolean {
  if (role === "Super Admin") return true;
  const rolePerms = parsed?.perms?.[role];
  return Array.isArray(rolePerms) && rolePerms.includes(perm);
}

/**
 * Phase 2.12 — checks whether a session user can download a server-authorized
 * backup. Super Admin always can; other users need backupAccess: true on
 * their persisted user record. Never trusts client-supplied values.
 */
function canBackup(me: { id: string; role: string; backupAccess?: boolean } | null, stateJson: string): boolean {
  if (!me) return false;
  if (me.role === "Super Admin") return true;
  if (me.backupAccess === true) return true;
  let parsed: unknown;
  try {
    parsed = JSON.parse(stateJson);
  } catch {
    return false;
  }
  const users = (parsed as { users?: unknown })?.users;
  const userRecord = Array.isArray(users)
    ? users.find(
        (u): u is { id?: unknown; backupAccess?: unknown } =>
          Boolean(u) && typeof u === "object" && (u as { id?: unknown }).id === me.id,
      )
    : undefined;
  return userRecord?.backupAccess === true;
}

/**
 * Phase 2.12 — projects the state JSON, redacting sensitive fields based on
 * the caller's role and permissions. The response structure is preserved;
 * only sensitive field values are replaced with null equivalents. Missing or
 * malformed permission config fails closed (maximum redaction).
 * Throws if stateJson is malformed — callers must not return the original
 * unredacted state on parse failure.
 */
function projectState(role: string, stateJson: string): string {
  let parsed: Record<string, unknown>;
  try {
    const raw = JSON.parse(stateJson) as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new Error("Unable to parse state for projection");
    }
    parsed = raw as Record<string, unknown>;
  } catch {
    throw new Error("Unable to parse state for projection");
  }

  const canSeeEmployee = roleHasPerm(parsed, role, "employee.manage");
  const canSeeVendor = roleHasPerm(parsed, role, "vendor.manage");
  const canSeeProductCost = roleHasPerm(parsed, role, "product.manage");
  const canSeeAsset = roleHasPerm(parsed, role, "asset.manage");
  const canSeeDamageValue = roleHasPerm(parsed, role, "stock.adjust");
  // Stock monitoring is server-owned operational data. Only roles that can
  // act on stock (or manage products) receive the notification center data;
  // everyone else gets the empty shape, never the persisted records.
  const canSeeMonitoring = ["stock.receive", "stock.issue", "stock.adjust", "product.manage"].some((p) =>
    roleHasPerm(parsed, role, p),
  );
  if (!canSeeMonitoring) {
    // Preserve the legacy shape (absent keys stay absent) while emptying any
    // persisted monitoring data the caller is not allowed to see.
    if (parsed.stockMonitoring !== undefined) parsed.stockMonitoring = [];
    if (parsed.stockNotifications !== undefined) parsed.stockNotifications = [];
  }

  // Redact login-account contact fields unless employee.manage. (Legacy
  // accounts may still carry these fields even though AppUser no longer does.)
  if (Array.isArray(parsed.users)) {
    parsed.users = parsed.users.map((u) => {
      const rec = u && typeof u === "object" && !Array.isArray(u) ? (u as Record<string, unknown>) : u;
      return canSeeEmployee
        ? rec
        : { ...(rec as Record<string, unknown>), phone: null, email: null, photo: null, leftDate: null, clearanceNote: null };
    });
  }

  // The real employee records live in `employees` (see Employee in
  // inventory-ops.ts). Redacting only `users` left phone/email/photo/clearance
  // data exposed to every authenticated session, so redact both arrays.
  if (Array.isArray(parsed.employees)) {
    parsed.employees = parsed.employees.map((e) => {
      const rec = e && typeof e === "object" && !Array.isArray(e) ? (e as Record<string, unknown>) : e;
      return canSeeEmployee
        ? rec
        : { ...(rec as Record<string, unknown>), phone: null, email: null, photo: null, leftDate: null, clearanceNote: null };
    });
  }

  // Redact vendor contact information unless vendor.manage
  if (Array.isArray(parsed.vendors)) {
    parsed.vendors = (parsed.vendors as unknown[]).map((x) => {
      const rec = x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : ({} as Record<string, unknown>);
      return canSeeVendor ? rec : { ...rec, contact: null, phone: null, email: null, address: null, notes: null };
    });
  }

  // Redact product unit costs unless product.manage
  if (Array.isArray(parsed.products)) {
    parsed.products = (parsed.products as unknown[]).map((x) => {
      const rec = x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : ({} as Record<string, unknown>);
      return canSeeProductCost ? rec : { ...rec, unitCost: null };
    });
  }

  // Redact asset cost and serial unless asset.manage
  if (Array.isArray(parsed.assets)) {
    parsed.assets = (parsed.assets as unknown[]).map((x) => {
      const rec = x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : ({} as Record<string, unknown>);
      return canSeeAsset ? rec : { ...rec, cost: null, serial: null };
    });
  }

  // Redact damage financial values unless stock.adjust
  if (Array.isArray(parsed.damages)) {
    parsed.damages = (parsed.damages as unknown[]).map((x) => {
      const rec = x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : ({} as Record<string, unknown>);
      return canSeeDamageValue ? rec : { ...rec, value: null };
    });
  }

  // Redact receipt line unit prices unless product.manage
  if (Array.isArray(parsed.receipts)) {
    parsed.receipts = (parsed.receipts as unknown[]).map((r) => {
      const rec = r && typeof r === "object" && !Array.isArray(r) ? (r as Record<string, unknown>) : ({} as Record<string, unknown>);
      const lines = rec.lines;
      return {
        ...rec,
        lines: Array.isArray(lines)
          ? lines.map((l) => {
              const lr = l && typeof l === "object" && !Array.isArray(l) ? (l as Record<string, unknown>) : ({} as Record<string, unknown>);
              return canSeeProductCost ? lr : { ...lr, unitPrice: null };
            })
          : lines,
      };
    });
  }

  // Redact issue line unit costs unless product.manage
  if (Array.isArray(parsed.issues)) {
    parsed.issues = (parsed.issues as unknown[]).map((i) => {
      const rec = i && typeof i === "object" && !Array.isArray(i) ? (i as Record<string, unknown>) : ({} as Record<string, unknown>);
      const lines = rec.lines;
      return {
        ...rec,
        lines: Array.isArray(lines)
          ? lines.map((l) => {
              const lr = l && typeof l === "object" && !Array.isArray(l) ? (l as Record<string, unknown>) : ({} as Record<string, unknown>);
              return canSeeProductCost ? lr : { ...lr, unitCost: null };
            })
          : lines,
      };
    });
  }

  return JSON.stringify(parsed);
}

/**
 * The exact read shape shared by GET /api/db and save-conflict responses:
 * in-memory monitoring reconciliation, then role projection and audit
 * redaction. This function never persists; GET and 409 recovery must agree.
 */
function projectStateForResponse(role: string, stateJson: string): string {
  let source = stateJson;
  try {
    const parsed = JSON.parse(stateJson) as Record<string, unknown>;
    const reconciled = reconcileStockMonitoring(parsed as never, new Date().toISOString());
    source = JSON.stringify(reconciled);
  } catch {
    // Fall back to the persisted state; projectState fails closed below.
  }
  let projected = projectState(role, source);
  if (!canAuditView(role, projected)) projected = redactAudit(projected);
  return projected;
}

/**
 * Phase 2.14 — server-side operational save authorization.
 *
 * Non-Super-Admin users can only modify data groups they have persisted
 * permission for. The server diffs client vs server state, checks
 * permissions per group, and applies only authorized changes. Redacted
 * fields from the client never wipe server values.
 *
 * Super Admin retains full whole-state save behavior.
 */
function applyAuthorizedChanges(
  role: string,
  serverJson: string,
  clientJson: string,
  actor?: { id: string; name: string; role: string },
): { ok: true; json: string } | { ok: false; status: number; error: string } {
  let server: Record<string, unknown>, client: Record<string, unknown>;
  try {
    server = JSON.parse(serverJson) as Record<string, unknown>;
  } catch {
    return { ok: false, status: 500, error: "Unable to read server state." };
  }
  try {
    client = JSON.parse(clientJson) as Record<string, unknown>;
  } catch {
    return { ok: false, status: 400, error: "Invalid state JSON." };
  }

  // Data groups that only Super Admin can modify
  const SUPER_ADMIN_ONLY = new Set([
    "users", "perms", "settings", "audit",
  ]);

  // Permission required to modify each operational data group
  const GROUP_PERM: Record<string, string> = {
    companies: "company.manage",
    departments: "employee.manage",
    employees: "employee.manage",
    vendors: "vendor.manage",
    products: "product.manage",
    receipts: "stock.receive",
    issues: "stock.issue",
    // Gift recipients are added while issuing, so the issuer may maintain them.
    clients: "stock.issue",
    returns: "return.manage",
    adjustments: "stock.adjust",
    damages: "stock.adjust",
    assets: "asset.manage",
    approvals: "approve",
  };

  // Deep merge: client values override server, but null/undefined client
  // fields preserve server values (protects redacted fields). Arrays are
  // merged by id so items the client never saw are never deleted.
  function deepMerge(serverVal: unknown, clientVal: unknown): unknown {
    if (clientVal === null || clientVal === undefined) return serverVal;
    if (Array.isArray(clientVal)) {
      if (!Array.isArray(serverVal)) return clientVal;
      const result = [...serverVal];
      for (const item of clientVal) {
        const idx = (result as Array<Record<string, unknown>>).findIndex((s) => Boolean(s) && Boolean(item) && (s as {id?:unknown}).id === (item as {id?:unknown}).id);
        if (idx >= 0) {
          result[idx] = deepMerge(result[idx], item);
        } else {
          result.push(item);
        }
      }
      return result;
    }
    if (typeof clientVal === "object" && clientVal !== null) {
      if (typeof serverVal !== "object" || serverVal === null || Array.isArray(serverVal)) return clientVal;
      const clientObj = clientVal as Record<string, unknown>;
      const serverObj = serverVal as Record<string, unknown>;
      const result: Record<string, unknown> = { ...serverObj };
      for (const key of Object.keys(clientObj)) {
        const cv = clientObj[key];
        if (cv !== null && cv !== undefined) {
          result[key] = deepMerge(serverObj[key], cv);
        }
      }
      return result;
    }
    return clientVal;
  }

  const result: Record<string, unknown> = { ...server };

  const serverRec = server as Record<string, unknown>;
  const clientRec = client as Record<string, unknown>;
  for (const key of Object.keys(clientRec)) {
    // Approval requests from non-approvers are appended below with strict
    // validation; this loop must never let a client edit or remove them.
    if (key === "approvals" && role !== "Super Admin") continue;

    // Super Admin only groups - never modifiable by non-Super Admin
    if (SUPER_ADMIN_ONLY.has(key)) {
      if (role !== "Super Admin") continue;
      result[key] = deepMerge(serverRec[key], clientRec[key]);
      continue;
    }

    // Permission-checked operational groups
    const perm = GROUP_PERM[key];
    if (perm) {
      const rolePerms = (serverRec.perms as Record<string, unknown> | undefined)?.[role];
      const hasPerm = role === "Super Admin" || (Array.isArray(rolePerms) && rolePerms.includes(perm));
      if (!hasPerm) continue; // keep server's version
      result[key] = deepMerge(serverRec[key], clientRec[key]);
      continue;
    }

    // Ledger and counters are derived data. They are handled explicitly below
    // rather than trusted from the client payload.
    if (key === "ledger" || key === "counters") continue;

    result[key] = deepMerge(serverRec[key], clientRec[key]);
  }

  const approvalRules: Array<[field: string, rule: string]> = [
    ["receipts", "receipt"], ["issues", "issue"],
    ["adjustments", "adjustment"], ["returns", "vendorReturn"],
  ];
  const approvalRulesEnabled = (server.settings as { approvals?: Record<string, boolean> } | undefined)?.approvals ?? {};

  if (role !== "Super Admin") {
    // Stock is computed from the ledger (stockMap), so accepting arbitrary
    // client ledger entries would let any signed-in user manufacture stock.
    // Accept a new entry only when its document type is permitted for this
    // role, it is attributed to the caller, and its reference matches a real
    // document in the saved, permission-checked state.
    const TYPE_PERM: Record<string, string> = {
      Receive: "stock.receive",
      // Takes a received receipt's stock back out; as an entry against an
      // existing document it additionally needs approve permission (below).
      "Receipt Cancelled": "stock.receive",
      Issue: "stock.issue",
      Reversal: "stock.issue",
      "Employee Return": "return.manage",
      "Vendor Return": "return.manage",
      Adjustment: "stock.adjust",
      Damage: "stock.adjust",
      Loss: "stock.adjust",
    };
    // Super Admin is the implicit grant holder even when its row is absent
    // from the perms map (the UI's DEFAULT_PERMS is client-side only).
    const permsMap = server.perms && typeof server.perms === "object" && !Array.isArray(server.perms) ? (server.perms as Record<string, unknown>) : {};
    const rolePerms = Array.isArray(permsMap[role]) ? (permsMap[role] as unknown[]) : [];
    const hasPerm = (perm?: string) => role === "Super Admin" || Boolean(perm && rolePerms.includes(perm));
    const canApprove = hasPerm("approve");

    // An approval rule must be enforced against the authoritative settings and
    // document statuses, never against client-supplied fields. Without this,
    // a Manager with `stock.adjust` could save a brand-new adjustment as
    // "Applied" with its own ledger entry and bypass the approval workflow.
    const blockedLedgerRefs = new Set<string>();
    if (!canApprove) {
      for (const [field, rule] of approvalRules) {
        if (approvalRulesEnabled[rule] !== true) continue;
        const serverStatus = new Map<string, string>();
        for (const d of Array.isArray(server[field]) ? server[field] : []) {
          const rec = d as { id?: unknown; status?: unknown } | null | undefined;
          if (typeof rec?.id === "string") {
            serverStatus.set(rec.id, typeof rec.status === "string" ? rec.status : "Pending Approval");
          }
        }
        result[field] = (Array.isArray(result[field]) ? result[field] : []).map((d: unknown) => {
          const rec = d as { id?: unknown; no?: unknown; status?: unknown } | null | undefined;
          if (!rec || typeof rec.id !== "string") return d;
          if (typeof rec.no === "string" && rec.no) blockedLedgerRefs.add(rec.no);
          const required = serverStatus.get(rec.id) ?? "Pending Approval";
          return rec.status === required ? d : { ...rec, status: required };
        });
      }
    }

    // Cancelling a received receipt reverses stock, which only an approver may
    // do; without approve permission the server's received record is kept.
    if (!canApprove && Array.isArray(result.receipts)) {
      const serverReceipts = new Map<string, unknown>(
        (Array.isArray(server.receipts) ? server.receipts : []).map((r) => [(r as { id?: unknown })?.id as string, r]),
      );
      result.receipts = result.receipts.map((d: unknown) => {
        const rec = d as { id?: unknown; status?: unknown } | null;
        const before = rec && typeof rec.id === "string" ? serverReceipts.get(rec.id) as { status?: unknown } | undefined : undefined;
        return before?.status === "Received" && rec?.status !== "Received" ? before : d;
      });
    }

    // Map document reference -> whether the document existed on the server.
    // Ledger entries for a brand-new document are a normal side effect of
    // creating it. Ledger entries against an existing document are only
    // legitimate when the caller finalised it (approve permission).
    const docState = new Map<string, boolean>();
    for (const [key, field] of [
      ["receipts", "no"], ["issues", "no"], ["returns", "no"],
      ["adjustments", "no"], ["damages", "reference"],
    ] as const) {
      const serverDocs = new Set(
        (Array.isArray(server[key]) ? server[key] : [])
          .map((d) => (d as Record<string, unknown> | null | undefined)?.[field])
          .filter((v: unknown): v is string => typeof v === "string" && v.length > 0),
      );
      for (const d of Array.isArray(result[key]) ? result[key] : []) {
        const ref = d?.[field];
        if (typeof ref === "string" && ref) docState.set(ref, serverDocs.has(ref));
      }
    }

    // A product's opening balance is accepted only in the save that creates
    // the product, from someone allowed to manage products, once, with a
    // positive quantity and the reference createProduct writes (OPEN-<code>).
    const serverProductIds = new Set(
      (Array.isArray(server.products) ? server.products : [])
        .map((p) => (p as { id?: unknown } | null | undefined)?.id)
        .filter((id: unknown): id is string => typeof id === "string"),
    );
    const newProductByOpeningRef = new Map<string, string>();
    for (const p of Array.isArray(result.products) ? result.products : []) {
      const rec = p as { id?: unknown; code?: unknown } | null | undefined;
      if (typeof rec?.id === "string" && typeof rec.code === "string" && !serverProductIds.has(rec.id)) {
        newProductByOpeningRef.set(`OPEN-${rec.code}`, rec.id);
      }
    }
    const openingAccepted = new Set<string>();

    const serverLedger = Array.isArray(server.ledger) ? server.ledger : [];
    const known = new Set(serverLedger.map((e) => (e as {id?:unknown} | null | undefined)?.id));
    const acceptedLedger = [...serverLedger];
    for (const entry of Array.isArray(client.ledger) ? client.ledger : []) {
      if (!entry || known.has(entry.id)) continue;
      if (entry.type === "Opening") {
        const productId = typeof entry.ref === "string" ? newProductByOpeningRef.get(entry.ref) : undefined;
        if (!hasPerm("product.manage") || !productId || productId !== entry.productId) continue;
        if (openingAccepted.has(productId) || typeof entry.qty !== "number" || !(entry.qty > 0)) continue;
        openingAccepted.add(productId);
        acceptedLedger.push(entry);
        continue;
      }
      const perm = TYPE_PERM[entry.type];
      if (!hasPerm(perm)) continue;
      if (typeof entry.ref !== "string" || !entry.ref) continue;
      if (blockedLedgerRefs.has(entry.ref)) continue;
      const existed = docState.get(entry.ref);
      if (existed === undefined || (existed && !canApprove)) continue;
      acceptedLedger.push(entry);
    }
    result.ledger = acceptedLedger;

    // The latest purchase price comes from the receipt, so the person who
    // receives stock does not also need product-editing permission. Derived
    // here from receipts this save finalized whose stock entries were accepted.
    const serverReceiptStatus = new Map<string, unknown>(
      (Array.isArray(server.receipts) ? server.receipts : [])
        .map((r) => [(r as { id?: unknown })?.id as string, (r as { status?: unknown })?.status]),
    );
    const acceptedReceiveRefs = new Set(
      acceptedLedger.filter((e) => (e as { type?: unknown })?.type === "Receive").map((e) => (e as { ref?: unknown }).ref),
    );
    const priceByProduct = new Map<string, number>();
    for (const r of Array.isArray(result.receipts) ? result.receipts : []) {
      const rec = r as { id?: unknown; no?: unknown; status?: unknown; lines?: unknown } | null;
      if (!rec || rec.status !== "Received" || serverReceiptStatus.get(rec.id as string) === "Received") continue;
      if (!acceptedReceiveRefs.has(rec.no)) continue;
      for (const l of Array.isArray(rec.lines) ? rec.lines : []) {
        const line = l as { productId?: unknown; unitPrice?: unknown };
        if (typeof line.productId === "string" && typeof line.unitPrice === "number" && Number.isFinite(line.unitPrice) && line.unitPrice > 0) {
          priceByProduct.set(line.productId, line.unitPrice);
        }
      }
    }
    if (priceByProduct.size > 0 && Array.isArray(result.products)) {
      result.products = result.products.map((p: unknown) => {
        const prod = p as { id?: unknown } | null;
        const price = prod && typeof prod.id === "string" ? priceByProduct.get(prod.id) : undefined;
        return price === undefined ? p : { ...(p as object), unitCost: price };
      });
    }

    // Counters are recomputed from document numbers that actually exist in the
    // saved state, starting from the server's values. This never lets a client
    // jump a sequence, while still advancing it when a document was added.
    const counters: Record<string, number> = { ...(server.counters ?? {}) };
    for (const [key, field] of [
      ["receipts", "no"], ["issues", "no"], ["returns", "no"],
      ["adjustments", "no"], ["assets", "tag"],
    ] as const) {
      for (const doc of Array.isArray(result[key]) ? result[key] : []) {
        const value = doc?.[field];
        if (typeof value !== "string") continue;
        const fixedAsset = /^(RC-FA)-(\d+)$/.exec(value);
        if (fixedAsset) {
          const n = Number(fixedAsset[2]);
          if (Number.isFinite(n) && n > (counters[fixedAsset[1]] ?? 0)) counters[fixedAsset[1]] = n;
          continue;
        }
        const match = /^([A-Za-z]+)-\d{4}-(\d+)$/.exec(value);
        if (!match) continue;
        const n = Number(match[2]);
        if (Number.isFinite(n) && n > (counters[match[1]] ?? 0)) counters[match[1]] = n;
      }
    }
    result.counters = counters;
  } else {
    result.ledger = deepMerge(server.ledger, client.ledger);
    result.counters = deepMerge(server.counters, client.counters);
  }

  // Audit is server-owned. Non-Super-Admin clients may APPEND their own new
  // entries only; actor fields are replaced with the authenticated session so
  // a crafted payload cannot attribute an action to someone else. Existing
  // entries are never editable or removable through this path.
  if (role !== "Super Admin" && actor && Array.isArray(client.audit)) {
    const known = new Set(
      (Array.isArray(server.audit) ? server.audit : [])
        .map((entry) => (entry as { id?: unknown } | null | undefined)?.id)
        .filter((id: unknown): id is string => typeof id === "string" && id.length > 0),
    );
    const appended: Array<Record<string, unknown>> = [];
    for (const entry of client.audit.slice(0, 100)) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const rec = entry as Record<string, unknown>;
      const id = rec.id;
      if (typeof id !== "string" || !id || known.has(id)) continue;
      known.add(id);
      appended.push({
        ...rec,
        id,
        at: typeof rec.at === "string" ? rec.at : new Date().toISOString(),
        userId: actor.id,
        userName: actor.name,
        role: actor.role,
        module: String(rec.module ?? ""),
        action: String(rec.action ?? ""),
        detail: String(rec.detail ?? ""),
      });
    }
    if (appended.length) result.audit = [...(Array.isArray(server.audit) ? server.audit : []), ...appended];
  }

  if (role !== "Super Admin") {
    // Non-approvers still need to submit approval requests through the normal
    // whole-state save path. Allow only actor-owned, undecided, pending
    // requests for a document that is pending under an authoritative rule.
    // Existing requests stay immutable; approval decisions remain server-owned.
    const serverApprovals = Array.isArray(server.approvals) ? server.approvals : [];
    const known = new Set(
      serverApprovals.map((a) => (a as { id?: unknown } | null | undefined)?.id),
    );
    const appended: Array<Record<string, unknown>> = [];
    for (const entry of Array.isArray(client.approvals) ? client.approvals.slice(0, 100) : []) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
      const rec = entry as Record<string, unknown>;
      const id = rec.id;
      if (typeof id !== "string" || !id || known.has(id)) continue;
      if (rec.requestedBy !== actor?.id || rec.status !== "Pending") continue;
      if (rec.decidedBy !== "" || rec.decidedAt !== "" || rec.comment !== "") continue;
      const rule = approvalRules.find(([, name]) => name === rec.kind);
      if (!rule || approvalRulesEnabled[rule[1]] !== true) continue;
      const refId = rec.refId;
      if (typeof refId !== "string" || !refId) continue;
      const targetDocs: unknown = result[rule[0]];
      const doc = (Array.isArray(targetDocs) ? targetDocs : [])
        .find((d: unknown) => (d as { id?: unknown } | null | undefined)?.id === refId) as { status?: unknown } | undefined;
      if (doc?.status !== "Pending Approval") continue;
      known.add(id);
      appended.push({
        ...rec,
        id,
        status: "Pending",
        requestedBy: actor?.id ?? "",
        requestedByName: actor?.name ?? "",
        requestedAt: typeof rec.requestedAt === "string" ? rec.requestedAt : new Date().toISOString(),
        decidedBy: "",
        decidedAt: "",
        comment: "",
      });
    }
    if (appended.length) result.approvals = [...serverApprovals, ...appended];
  }

  // Monitoring records/notifications are never client-authored. Keep the
  // authoritative arrays even if a crafted payload contains them; alerts are
  // derived from the resulting ledger inside the save transaction.
  result.stockMonitoring = server.stockMonitoring ?? [];
  result.stockNotifications = server.stockNotifications ?? [];

  return { ok: true, json: JSON.stringify(result) };
}

export async function GET(req: Request) {
  const action = actionOf(req);
  const { searchParams } = new URL(req.url);

  // Backup export (server-authorized, returns complete unredacted state)
  if (action === "backup") {
    const me = await sessionUser();
    if (!me) return reply({ error: "Sign in required." }, 401);
    const s = await loadState();
    if (!s) return reply({ error: "No state to back up." }, 404);
    if (!canBackup(me, s.json)) return reply({ error: "Backup access is required." }, 403);
    let parsed: unknown;
    try {
      parsed = JSON.parse(s.json);
    } catch {
      return reply({ error: "Unable to read application state." }, 500);
    }
    // Backup export is read-only. A top-level cross-site GET navigation sends
    // the session cookie without an Origin header, so updating lastBackupAt
    // here would be an unauthenticated-by-Origin CSRF write. Return the exact
    // persisted snapshot; backup timestamps belong on an explicit save action.
    const warnings: string[] = [];
    const fileStorage = await import("../../../lib/file-storage.ts");
    try {
      const attachments = await fileStorage.enumerateBackupAttachments({
        listFiles: () => fileStorage.listFiles(),
        getFile: (fileId) => fileStorage.getFile(fileId),
      });
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        (parsed as Record<string, unknown>)._attachments = {
          format: "pids-attachments-v1",
          files: attachments.files,
        };
      }
      // Never silently degrade a backup: attachments contain receipt PII and
      // the owner must be told when any of it was omitted.
      warnings.push(...attachments.warnings);
    } catch {
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        (parsed as Record<string, unknown>)._attachments = {
          format: "pids-attachments-v1",
          files: [],
        };
      }
      warnings.push(fileStorage.BACKUP_ATTACHMENTS_OMITTED_WARNING);
    }
    const d = new Date();
    const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}-${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}`;
    const base = parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
    return NextResponse.json({ ...base, warnings }, {
      status: 200,
      headers: {
        "content-disposition": `attachment; filename="pids-backup-${stamp}.json"`,
      },
    });
  }

  // Attachments diagnostics: counts of metadata vs. physical files on disk,
  // plus receipt-link orphans. Read-only; exposes counts only, never paths.
  if (action === "attachments-diagnostics") {
    const me = await sessionUser();
    if (!me) return reply({ error: "Sign in required." }, 401);
    const s = await loadState();
    if (!s) {
      return reply({ ok: true, total: 0, missingPhysical: 0, orphanReceipts: 0, byMimeType: {} });
    }
    if (!canBackup(me, s.json)) return reply({ error: "Backup access is required." }, 403);
    try {
      const fileStorage = await import("../../../lib/file-storage.ts");
      const fsPromises = await import("node:fs/promises");
      const files = await fileStorage.listFiles();
      const byMimeType: Record<string, number> = {};
      let missingPhysical = 0;
      for (const f of files) {
        byMimeType[f.mimeType] = (byMimeType[f.mimeType] ?? 0) + 1;
        try {
          await fsPromises.access(fileStorage.filePathFor(f.storedName));
        } catch {
          missingPhysical++;
        }
      }
      let orphanReceipts = 0;
      try {
        const orphans = await fileStorage.detectOrphanUploads();
        orphanReceipts = orphans.orphanedMetadata.length;
      } catch { /* orphan detection is best effort */ }
      return reply({ ok: true, total: files.length, missingPhysical, orphanReceipts, byMimeType });
    } catch {
      return reply({ ok: false, error: "Could not read attachment metadata." }, 500);
    }
  }

  // Full state load (used by AuthGate and the useApp poll) — authenticated only.
  // Phase 2.12: sensitive fields are redacted based on server-side role/permission.
  // Phase 2.13: audit records are additionally redacted for callers without audit.view.
  if (!action) {
    const auth = await authorizeStateReader();
    if (!auth.ok) return reply({ error: auth.error }, auth.status);
    const s = await loadState();
    if (!s) {
      return reply({ state: null, version: null }, 404);
    }
    const me = await sessionUser();
    if (!me) return reply({ error: "Sign in required." }, 401);
    // Reconcile derived stock-monitoring alerts in memory so baseline
    // corrections and stale persisted monitoring state become visible without
    // waiting for a stock mutation. GET is never a writer: a top-level
    // cross-site navigation sends the session cookie without an Origin header,
    // so persisting here is a CSRF write and can pair another writer's state
    // with a stale client snapshot. All persistence goes through authenticated
    // POST/PUT actions or the server-owned monitoring endpoint.
    let stateJson: string;
    try {
      stateJson = projectStateForResponse(me.role, s.json);
    } catch {
      return reply({ error: "Unable to read application state." }, 500);
    }
    return reply({ state: stateJson, version: s.version });
  }

  if (action === "session") {
    const u = await sessionUser();
    const state = await loadState();
    return reply({
      user: u ? { id: u.id, name: u.name, role: u.role } : null,
      // PostgreSQL-only: setup is needed when there is no app state or no active
      // user in app_state.json.users.
      setupNeeded: !state || !stateHasActiveUsers(state.json),
    });
  }

  // Account enumeration is intentionally removed: login and account lookup use
  // owner-chosen identifiers, and no active/inactive user list is public.
  if (action === "users") return reply({ error: "Not found." }, 404);

  if (action === "table") {
    const me = await sessionUser();
    if (!me) return reply({ error: "Sign in required." }, 401);
    // Phase 2.8 containment: no server-side per-table permission model exists
    // and the endpoint has no in-repo callers, so reads are restricted to the
    // Super Admin instead of trusting client-side can() checks. The whitelist
    // below remains the only SQL-table selection mechanism (fail closed).
    if (me.role !== "Super Admin") return reply({ error: "Only the Super Admin can read raw tables." }, 403);
    const table = searchParams.get("table");
    if (!table) return reply({ error: "Missing table param" }, 400);
    // Simple table read (safe: only whitelisted tables, and never the auth tables)
    const allowed = [
      "companies",
      "departments",
      "employees",
      "vendors",
      "products",
      "receipts",
      "issues",
      "returns",
      "adjustments",
      "damages",
      "assets",
      "approvals",
      "audit",
      "ledger",
      "counters",
      "settings",
    ];
    if (!allowed.includes(table)) return reply({ error: "Table not allowed" }, 403);
    const pg = await import("../../../lib/db-pg.ts");
    await pg.initializeSchema();
    const rows = await pg.getTable<Record<string, unknown>>(table);
    return reply({ rows });
  }

  return reply({ error: "Not found." }, 404);
}

/* ---- POST: /api/db?action=save|password ---- */
/* ---- PUT: /api/db?action=save|clear     ---- */

/**
 * Phase 2.7 — shared authorization for whole-state replacement.
 *
 * The save actions replace the ENTIRE application state (users, roles, the
 * permission matrix, audit history) in one write, so the endpoint is the
 * highest-privilege operation in the app. It is guarded with:
 *   401 — no valid session (checked BEFORE any body parsing or DB write);
 *   403 — session valid but the caller is not the Super Admin.
 *
 * This is deliberate temporary containment, not the final authorization
 * architecture: non-Super Admin users cannot save through the global state
 * endpoint until granular, domain-specific write APIs with server-side
 * permission checks exist.
 */
async function authorizeStateWriter(): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const me = await sessionUser();
  if (!me) return { ok: false, status: 401, error: "Sign in required." };
  if (me.role !== "Super Admin") return { ok: false, status: 403, error: "Only the Super Admin can replace the application state." };
  return { ok: true };
}

/**
 * Extracts and type-checks the save payload from the parsed body.
 * Accepts `state` either as the documented JSON string or as the client's
 * object form (InventoryManagement pushes `{ state: <object>, version }`).
 */
function savePayload(body: Record<string, unknown>): { state: string; version: number } | { error: string } {
  if (body.state === undefined || body.state === null) return { error: "Missing state" };
  if (typeof body.state !== "string" && typeof body.state !== "object") return { error: "Missing state" };
  const state = typeof body.state === "string" ? body.state : JSON.stringify(body.state);
  if (body.version === undefined || body.version === null || typeof body.version !== "number") {
    return { error: "Missing version" };
  }
  return { state, version: body.version };
}

export async function POST(req: Request) {
  const action = actionOf(req);

  if (action === "save") {
    // Authorization FIRST: a rejected caller gets 401/403 before any origin,
    // content-type or body work (Phase 2.7 ordering contract preserved).
    const auth = await authorizeStateWriter();
    if (!auth.ok) return reply({ error: auth.error }, auth.status);
    if (!requestOriginIsTrusted(req)) return reply({ error: "Cross-origin request rejected." }, 403);
    // Phase 2.9: full-state saves need the 12 MB transport cap (the state
    // itself is validated to 10 MB post-parse by validateState).
    const g = await readJsonBody(req, REQUEST_BODY_LIMITS.save);
    if (!g.ok) return reply({ error: g.error }, g.status);
    const p = savePayload(g.body);
    if ("error" in p) return reply({ error: p.error }, 400);
    // Phase 2.9: the state string is parsed safely; malformed JSON or an
    // invalid shape is a controlled 400, never a thrown 500.
    const parsed = safeStateJson(p.state);
    if (parsed === null) return reply({ error: "Invalid JSON." }, 400);
    const v = validateState(parsed);
    if (!v.ok) return reply({ error: v.error }, 400);
    const pv = validateProductState(parsed);
    if (!pv.ok) return reply({ error: pv.error }, 400);
    const current = await loadState();
    const ov = validateOrgChanges(current ? safeStateJson(current.json) : null, parsed);
    if (!ov.ok) return reply({ error: ov.error }, 400);
    const outcome = await saveState(p.state, p.version, (serverJson) => mergeMonitoringOnSave(p.state, serverJson));
    if (!outcome.ok) {
      // Genuine version conflict. On a stale-version conflict the save
      // transaction itself hands back the authoritative row, so answer with
      // exactly the { state, version } shape GET /api/db returns — the
      // frontend's conflict-recovery path applies it and asks the user to
      // repeat the action. When no state row exists there is nothing
      // authoritative to return, so answer with the explicit conflict error
      // rather than fabricated or stale state.
      if (outcome.state === null) {
        return reply({ error: "Conflict: another writer saved first. Reload and try again." }, 409);
      }
      // Match GET's projection so the client can recover from the returned
      // snapshot without receiving fields this role cannot read.
      const me = await sessionUser();
      if (!me) return reply({ error: "Sign in required." }, 401);
      let conflictState: string;
      try {
        conflictState = projectStateForResponse(me.role, outcome.state);
      } catch {
        return reply({ error: "Unable to read application state." }, 500);
      }
      return reply({ state: conflictState, version: outcome.version }, 409);
    }
    return reply({ ok: true, version: outcome.version });
  }

  if (action === "restore") {
    const me = await sessionUser();
    if (!me || me.role !== "Super Admin") return reply({ error: "Only the Super Admin can restore a backup." }, 403);
    if (!requestOriginIsTrusted(req)) return reply({ error: "Cross-origin request rejected." }, 403);
    const g = await readJsonBody(req, REQUEST_BODY_LIMITS.restore);
    if (!g.ok) return reply({ error: g.error }, g.status);
    if (typeof g.body.state !== "string") return reply({ error: "Missing state" }, 400);
    const parsed = safeStateJson(g.body.state);
    if (parsed === null) return reply({ error: "Invalid JSON." }, 400);
    const v = validateState(parsed);
    if (!v.ok) return reply({ error: v.error }, 400);
    const pv = validateProductState(parsed);
    if (!pv.ok) return reply({ error: pv.error }, 400);
    const attachments = Array.isArray(g.body.attachments) ? g.body.attachments : [];
    const fileStorage = await import("../../../lib/file-storage.ts");
    let staging;
    try {
      staging = await fileStorage.stageBackupAttachments(attachments as never[]);
    } catch {
      return reply({ error: "Attachment staging failed." }, 500);
    }
    if (staging.conflicts.length || staging.failed.length) {
      await fileStorage.discardStagedAttachments(staging);
      return reply({ error: "Attachment restore failed.", conflicts: staging.conflicts, failed: staging.failed }, 409);
    }

    const snapshots = new Map<string, Buffer | null>();
    for (const item of staging.staged) {
      snapshots.set(
        item.destinationPath,
        fs.existsSync(item.destinationPath) ? await fs.promises.readFile(item.destinationPath) : null,
      );
    }

    let promoted: Awaited<ReturnType<typeof fileStorage.promoteStagedAttachments>> = [];
    try {
      const current = await loadState();
      promoted = await fileStorage.promoteStagedAttachments(staging);
      // Byte-identical files that were skipped still need their metadata row.
      // State and every metadata row share one PostgreSQL transaction: a
      // dangling or conflicting row rolls the version back instead of leaving
      // attachments permanently 404 after a partial commit.
      const metadata = fileStorage.attachmentMetadataForRestore(promoted, staging.skipped);
      const outcome = await saveStateWithAttachmentMetadata(g.body.state, current?.version ?? null, metadata);
      if (!outcome.ok) {
        const compensation = await fileStorage.compensatePromotedAttachments(promoted, snapshots);
        await fileStorage.discardStagedAttachments(staging);
        if (!compensation.ok) {
          return reply(
            { error: "Restore conflict and attachment compensation failed. Manual recovery required.", compensationFailed: compensation.failed },
            500,
          );
        }
        return reply({ error: "Restore conflict." }, 409);
      }
      await fileStorage.discardStagedAttachments(staging);
      return reply({ ok: true, version: outcome.version });
    } catch {
      const compensation = await fileStorage.compensatePromotedAttachments(promoted, snapshots);
      await fileStorage.discardStagedAttachments(staging).catch(() => undefined);
      if (!compensation.ok) {
        return reply(
          { error: "Restore failed and attachment compensation failed. Manual recovery required.", compensationFailed: compensation.failed },
          500,
        );
      }
      return reply({ error: "Restore failed." }, 500);
    }
  }

  if (action === "password") {
    // Legacy compatibility endpoint, kept in sync with /api/auth/password.
    // Authorization FIRST: a rejected caller never triggers the Origin gate,
    // the body read or the parse (Phase 2.7 ordering contract, same shape).
    const me = await sessionUser();
    if (!me || me.role !== "Super Admin") return reply({ error: "Only the Super Admin can set passwords." }, 403);
    if (!requestOriginIsTrusted(req)) return reply({ error: "Cross-origin request rejected." }, 403);
    const g = await readJsonBody(req, REQUEST_BODY_LIMITS.authSmall);
    if (!g.ok) return reply({ error: g.error }, g.status);
    const userId = String(g.body.userId ?? "");
    const password = typeof g.body.password === "string" ? g.body.password : "";
    const policyError = checkPasswordPolicy(password);
    if (policyError === "too_long") return reply({ error: "Password must be at most 128 characters." }, 400);
    if (policyError) return reply({ error: "Password must be at least 8 characters." }, 400);
    if (!(await readUsers()).some((u) => u.id === userId)) {
      return reply({ error: "Unable to update that account." }, 404);
    }
    await setPassword(userId, password);
    return reply({ ok: true, temporary: true });
  }

  // Unknown actions must fail closed, never silently succeed.
  return reply({ error: "Not found." }, 404);
}

export async function PUT(req: Request) {
  const action = actionOf(req);
  // The app's save flow calls `PUT /api/db` without an action param (see
  // InventoryManagement.push()); default it to "save" so the client contract
  // and the documented `PUT /api/db?action=save` both work. Unknown actions
  // stay fail-closed: only the empty action defaults to save.
  const effectiveAction = action || "save";

  if (effectiveAction === "save") {
    // Authentication FIRST — sessionUser resolves the caller from the session cookie.
    const me = await sessionUser();
    if (!me) return reply({ error: "Sign in required." }, 401);
    if (!requestOriginIsTrusted(req)) return reply({ error: "Cross-origin request rejected." }, 403);
    const g = await readJsonBody(req, REQUEST_BODY_LIMITS.save);
    if (!g.ok) return reply({ error: g.error }, g.status);
    const p = savePayload(g.body);
    if ("error" in p) return reply({ error: p.error }, 400);
    const parsed = safeStateJson(p.state);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return reply({ error: "Invalid JSON." }, 400);
    }

    const s = await loadState();
    if (!s) return reply({ state: null, version: null }, 404);

    let merged: unknown;
    if (me.role === "Super Admin") {
      // Super Admin: whole-state save (existing behavior)
      merged = parsed;
    } else {
      // Non-Super-Admin: merge first. The client payload is redacted (e.g.
      // unitCost: null), so validating it before the merge would reject valid
      // saves. Authoritative server values are restored by the merge.
      const result = applyAuthorizedChanges(me.role, s.json, p.state, me);
      if (!result.ok) return reply({ error: result.error }, result.status);
      merged = safeStateJson(result.json);
    }
    if (merged === null) return reply({ error: "Invalid state." }, 400);

    const v = validateState(merged);
    if (!v.ok) return reply({ error: v.error }, 400);
    const pv = validateProductState(merged);
    if (!pv.ok) return reply({ error: pv.error }, 400);
    const ov = validateOrgChanges(safeStateJson(s.json), merged);
    if (!ov.ok) return reply({ error: ov.error }, 400);

    const stateJson = typeof merged === "string" ? merged : JSON.stringify(merged);
    // Monitoring is server-owned and derived inside the same locked
    // transaction as the stock save, so every inventory operation that
    // changes the ledger is covered without a second stock calculation.
    const outcome = await saveState(stateJson, p.version, (serverJson) => mergeMonitoringOnSave(stateJson, serverJson));
    if (!outcome.ok) {
      // Genuine version conflict. On a stale-version conflict the save
      // transaction itself hands back the authoritative row, so answer with
      // exactly the { state, version } shape GET /api/db returns — the
      // frontend's conflict-recovery path applies it and asks the user to
      // repeat the action. When no state row exists there is nothing
      // authoritative to return, so answer with the explicit conflict error
      // rather than fabricated or stale state.
      if (outcome.state === null) {
        return reply({ error: "Conflict: another writer saved first. Reload and try again." }, 409);
      }
      // The conflict row is authoritative, but it must follow the same
      // read projection as GET /api/db before it is sent to any caller.
      let conflictState: string;
      try {
        conflictState = projectStateForResponse(me.role, outcome.state);
      } catch {
        return reply({ error: "Unable to read application state." }, 500);
      }
      return reply({ state: conflictState, version: outcome.version }, 409);
    }
    return reply({ ok: true, version: outcome.version });
  }

  if (effectiveAction === "clear") {
    // Bodyless by design: no payload is required, so there is NO JSON
    // content-type check and NO body read/parse here. Authorization first,
    // then the Origin gate, then the atomic clear.
    const me = await sessionUser();
    if (!me || me.role !== "Super Admin") {
      return reply({ error: "Only the Super Admin can clear all data." }, 403);
    }
    if (!requestOriginIsTrusted(req)) {
      return reply({ error: "Cross-origin request rejected." }, 403);
    }
    // All DB/auth/attachment-metadata rows are cleared atomically. Physical
    // upload files are wiped only after the DB transaction commits; a wipe
    // failure is surfaced explicitly so operators do not assume a clean state.
    try {
      const pg = await import("../../../lib/db-pg.ts");
      await pg.clearAppState();
    } catch (e) {
      console.error(JSON.stringify({ level: "error", event: "clear_failed", reason: e instanceof Error ? e.name : "unknown_error" }));
      return reply({ error: "Clear failed." }, 500);
    }

    try {
      const wipe = await wipeAllUploadFiles();
      if (wipe.failed.length > 0) {
        console.error(JSON.stringify({ level: "error", event: "clear_upload_wipe_failed", failedCount: wipe.failed.length }));
        return reply({ error: "Database cleared, but removing uploaded files failed. Manual storage cleanup is required before reuse." }, 500);
      }
    } catch (e) {
      console.error(JSON.stringify({ level: "error", event: "clear_upload_wipe_failed", reason: e instanceof Error ? e.name : "unknown_error" }));
      return reply({ error: "Database cleared, but removing uploaded files failed. Manual storage cleanup is required before reuse." }, 500);
    }

    return reply({ ok: true, message: "All data cleared." });
  }

  return reply({ error: "Not found." }, 404);
}

/** Safe parse of the `state` string field (malformed → null, never throws). */
function safeStateJson(state: string): unknown {
  try {
    return JSON.parse(state);
  } catch {
    return null;
  }
}

/**
 * Server-side validation of product data in the application state.
 * Never trusts client-provided values: enforces unique codes, required
 * fields, and non-negative numeric values. Applied to both Super Admin
 * and non-Super Admin saves.
 */
function validateProductState(parsed: unknown): { ok: true } | { ok: false; error: string } {
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "Invalid state shape." };
  }
  const products = (parsed as Record<string, unknown>).products;
  if (!Array.isArray(products)) return { ok: true }; // no products section to validate

  const seenCodes = new Set<string>();
  for (const p of products) {
    if (!p || typeof p !== "object" || Array.isArray(p)) {
      return { ok: false, error: "Every product must be an object." };
    }
    const prod = p as Record<string, unknown>;
    const code = typeof prod.code === "string" ? prod.code.trim() : "";
    const name = typeof prod.name === "string" ? prod.name.trim() : "";
    if (!code || !name) {
      return { ok: false, error: "Every product needs a non-empty code and name." };
    }
    const upperCode = code.toUpperCase();
    if (seenCodes.has(upperCode)) {
      return { ok: false, error: `Duplicate product code: ${code}.` };
    }
    seenCodes.add(upperCode);

    for (const field of ["packSize", "unitWeightKg", "minStock", "unitCost"]) {
      const v = prod[field];
      if (v !== undefined && (typeof v !== "number" || !Number.isFinite(v) || v < 0)) {
        return { ok: false, error: `Product ${code}: ${field} must be a non-negative number.` };
      }
    }
    const status = prod.status;
    if (status !== "Active" && status !== "Inactive") {
      return { ok: false, error: `Product ${code}: status must be Active or Inactive.` };
    }
  }

  const vendors = (parsed as Record<string, unknown>).vendors;
  if (Array.isArray(vendors)) {
    const seenNames = new Set<string>();
    for (const v of vendors) {
      if (!v || typeof v !== "object" || Array.isArray(v)) {
        return { ok: false, error: "Every vendor must be an object." };
      }
      const rawName = (v as Record<string, unknown>).name;
      const name = typeof rawName === "string" ? rawName.trim() : "";
      if (!name) return { ok: false, error: "Every vendor needs a non-empty name." };
      const lower = name.toLowerCase();
      if (seenNames.has(lower)) return { ok: false, error: `Duplicate vendor name: ${name}.` };
      seenNames.add(lower);
    }
  }
  return { ok: true };
}
