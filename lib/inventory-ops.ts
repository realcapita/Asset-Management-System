/* =========================================================
   PURE INVENTORY BUSINESS LOGIC
   Extracted from app/components/InventoryManagement.tsx
   All functions are pure: Db in, Result out. No React, no DOM.
   ========================================================= */

import type { MonitoringActionName, ProductStockMonitoring, StockNotification } from "./stock-monitoring.ts";

export type Role = "Super Admin" | "Sub Admin" | "Manager" | "Receptionist";
export const ROLES: Role[] = ["Super Admin", "Sub Admin", "Manager", "Receptionist"];
export const RANK: Record<Role, number> = { "Super Admin": 0, "Sub Admin": 1, Manager: 2, Receptionist: 3 };

export const PERMS = [
  ["product.manage", "Manage products"],
  ["stock.receive", "Receive stock"],
  ["stock.issue", "Distribute products"],
  ["stock.adjust", "Adjust / damage / loss / stock take"],
  ["return.manage", "Handle returns"],
  ["vendor.manage", "Manage vendors"],
  ["employee.manage", "Manage employees"],
  ["company.manage", "Manage companies"],
  ["asset.manage", "Manage assets"],
  ["approve", "Approve requests"],
  ["report.view", "View reports"],
  ["user.manage", "Manage users"],
  ["audit.view", "View audit log"],
] as const;
export type Perm = (typeof PERMS)[number][0] | "backup";

export type ActiveState = "Active" | "Inactive";
/** "Office" is the current UI value; the others remain valid for saved data. */
export type OfficeCategory = "Office" | "Corporate Office" | "Sales Office" | "Warehouse" | "Other";

export type AppUser = {
  id: string; name: string; role: Role; employeeId: string; active: boolean;
  backupAccess: boolean; createdBy: string; createdAt: string;
  /** Optional company-owned login identity; legacy accounts may lack both. */
  username?: string; email?: string;
};

export type Company = {
  id: string; name: string; code: string; type: string; officeCategory: OfficeCategory; location: string;
  address: string; phone: string; email: string; manager: string; status: ActiveState; logo: string;
  createdAt: string; updatedAt: string;
  /** Designations used at this company. Absent on offices saved before designations existed. */
  designations?: string[];
};

export type Department = { id: string; companyId: string; code: string; name: string; head: string; status: ActiveState };

export type Transfer = {
  date: string; fromCompanyId: string; fromDeptId: string; toCompanyId: string; toDeptId: string; by: string; note: string;
};

export type Employee = {
  id: string; empId: string; name: string; companyId: string; departmentId: string; designation: string;
  joiningDate: string; phone: string; email: string; photo: string; status: "Active" | "Inactive" | "Left";
  leftDate: string; clearanceNote: string; transfers: Transfer[];
};

export type Vendor = {
  id: string; name: string; contact: string; phone: string; email: string; address: string; notes: string; status: ActiveState;
};

/** People or companies outside the group who receive gifts. */
export type Client = {
  id: string; name: string; organization: string; phone: string; email: string; address: string; notes: string;
  status: ActiveState; createdAt: string; createdBy: string;
};
export type ClientForm = Pick<Client, "name" | "organization" | "phone" | "email" | "address" | "notes"> & { status?: ActiveState };

export type ItemType = "Consumable" | "Reusable Asset";
export type Audience = "General" | "Employee" | "Client" | "Guest" | "Event";

export type Product = {
  id: string; code: string; name: string; category: string; itemType: ItemType; intendedFor: Audience;
  baseUnit: string; packUnit: string; packSize: number; unitWeightKg: number; minStock: number; unitCost: number;
  vendorId: string; location: string; image: string; status: ActiveState; createdAt: string; updatedAt: string;
  /** Early-warning level: stock at or below this (but above minStock) shows an amber "mid stock" alert. 0 = off. */
  midStock?: number;
  /** Set when a never-used product created by mistake is deleted (kept on the server, hidden in the app). */
  removedAt?: string; removedBy?: string; removedReason?: string;
};

export type ReceiptLine = { productId: string; qty: number; unitPrice: number };
export type Receipt = {
  id: string; no: string; date: string; vendorId: string; invoiceNo: string; challanNo: string; challanImage: string;
  receivedBy: string; destination: string; notes: string; lines: ReceiptLine[];
  status: "Pending Approval" | "Received" | "Rejected" | "Cancelled"; createdBy: string;
  /** "Office" = stock already in the office (no vendor, no challan). Absent on older receipts = "Vendor". */
  source?: ReceiptSource;
  cancelledAt?: string; cancelledBy?: string; cancelReason?: string;
};
export type ReceiptSource = "Vendor" | "Office";

export type RecipientType = "Employee" | "Department" | "Office" | "Client" | "Guest" | "Other";
export type Usage = "Personal" | "Office" | "Gift";
export type IssueLine = { productId: string; qty: number; unitCost: number; returnedQty: number; lostQty: number };
export type IssueStatus = "Pending Approval" | "Awaiting Acknowledgement" | "Completed" | "Rejected" | "Reversed";
export type Issue = {
  id: string; no: string; date: string; recipientType: RecipientType; usage: Usage; employeeId: string; departmentId: string;
  recipientName: string; recipientOrg: string; event: string; purpose: string; lines: IssueLine[]; issuedBy: string;
  handover: "Direct" | "Intermediary"; intermediary: string; notes: string; status: IssueStatus; pin: string;
  ackAt: string; ackBy: string; createdBy: string;
  /** Set when the recipient is a registered client. Absent on older issues. */
  clientId?: string;
  /** Set when the recipient is an office. Absent on older issues. */
  officeId?: string;
  /** Set when the recipient is a responsible person for an office distribution. Absent on older issues. */
  responsiblePersonId?: string;
};

export type Alloc = { issueId: string; idx: number; qty: number };
export type ReturnLine = { productId: string; qty: number; condition: string; alloc: Alloc[] };
export type ReturnStatus = "Pending Approval" | "Pending Inspection" | "Completed" | "Returned to Vendor" | "Credited" | "Rejected";
export type ReturnDoc = {
  id: string; no: string; date: string; source: "Employee" | "Vendor"; employeeId: string; vendorId: string; receiptId: string;
  lines: ReturnLine[]; reason: string; receivedBy: string; notes: string; status: ReturnStatus; creditAmount: number;
  inspection: string; createdBy: string;
};

export type AdjKind = "Increase" | "Decrease" | "Damage" | "Loss";
export type Adjustment = {
  id: string; no: string; date: string; productId: string; kind: AdjKind; qty: number; reason: string; by: string;
  status: "Pending Approval" | "Applied" | "Rejected";
};

export type Damage = {
  id: string; date: string; productId: string; qty: number; kind: "Damage" | "Loss";
  source: "Stock" | "Employee Return" | "Employee Loss"; employeeId: string; reference: string; reason: string; by: string; value: number;
};

export type AssetStatus = "In Store" | "Assigned" | "Under Repair" | "Disposed" | "Lost";
export type AssetCondition = "New" | "Good" | "Fair" | "Poor" | "Damaged";
export type AssetVerificationResult = "Matched" | "Discrepancy";

/** Legacy history uses a free-form action; new events use this set. */
export type AssetHistoryAction =
  | "Registered" | "Updated" | "Assigned" | "Returned to store" | "Transferred"
  | "Repair" | "Repair completed" | "Disposed" | "Lost" | "Marked lost at clearance"
  | "Condition Changed" | "Verified" | "Verification discrepancy" | "Found" | "Deleted" | AssetStatus;

export type AssetHistoryEntry = {
  date: string; action: AssetHistoryAction | string; by: string; note: string; employeeId: string;
  fromHolder?: string; toHolder?: string; condition?: string; discrepancy?: boolean;
};

export type AssetVerification = {
  at: string; by: string; result: AssetVerificationResult; note: string; condition?: string;
};

export type Asset = {
  id: string; tag: string; name: string; category: string; serial: string; vendorId: string; companyId: string;
  purchaseDate: string; warrantyUntil: string; cost: number; condition: string; status: AssetStatus;
  holderType: "None" | "Employee" | "Department" | "Person"; employeeId: string; departmentId: string; image: string; notes: string;
  /** Name of a holder who is not on the employee list (holderType "Person"). */
  holderName?: string;
  /**
   * Set when a unit registered by mistake is deleted. The record stays on the
   * server for accountability but is hidden from the register, counts and reports.
   */
  removedAt?: string; removedBy?: string; removedReason?: string;
  history: AssetHistoryEntry[];
  /** Lightweight physical-verification state. Absent on legacy assets. */
  verification?: AssetVerification;
  /** Set by verification; absent on legacy assets is treated as false. */
  discrepancy?: boolean;
  createdAt?: string; updatedAt?: string;
};

export type ApprovalKind = "receipt" | "issue" | "adjustment" | "vendorReturn" | "userDeactivate";
export type Approval = {
  id: string; kind: ApprovalKind; refId: string; title: string; detail: string; requestedBy: string; requestedByName: string;
  requestedAt: string; status: "Pending" | "Approved" | "Rejected"; decidedBy: string; decidedAt: string; comment: string;
};

export type AuditEntry = {
  id: string; at: string; userId: string; userName: string; role: string; module: string; action: string; detail: string;
};

export type LedgerType =
  | "Opening" | "Receive" | "Issue" | "Employee Return" | "Vendor Return" | "Adjustment" | "Damage" | "Loss" | "Reversal"
  | "Receipt Cancelled";

export type LedgerEntry = {
  id: string; at: string; date: string; productId: string; type: LedgerType; qty: number; ref: string;
  party: string; by: string; note: string;
};

export type Settings = {
  approvals: Record<ApprovalKind, boolean>;
  deadStockDays: number;
  backupReminderDays: number;
  lastBackupAt: string;
};

export type Db = {
  users: AppUser[]; perms: Record<Role, Perm[]>; companies: Company[]; departments: Department[]; employees: Employee[];
  vendors: Vendor[]; products: Product[]; receipts: Receipt[]; issues: Issue[]; returns: ReturnDoc[];
  adjustments: Adjustment[]; damages: Damage[]; assets: Asset[]; ledger: LedgerEntry[]; approvals: Approval[];
  audit: AuditEntry[]; counters: Record<string, number>; settings: Settings;
  /** Server-owned product stock monitoring state (never applied to assets). */
  stockMonitoring?: ProductStockMonitoring[];
  stockNotifications?: StockNotification[];
  /** Gift recipients outside the group. Absent on states saved before clients existed. */
  clients?: Client[];
};

export type Result = { db: Db; error?: string; message?: string };

export type Ctx = {
  db: Db;
  user: AppUser;
  stock: Record<string, number>;
  can: (p: Perm) => boolean;
  run: (fn: (d: Db) => Result, audit?: { module: string; action: string; detail: string }) => boolean;
  notify: (msg: string, tone?: "ok" | "error") => void;
  flush?: () => Promise<void>;
  /** Set by the shell so in-app links can open the top-level Approvals page. */
  goApprovals?: () => void;
  /** Re-reads authoritative server state after a server-owned monitoring action. */
  reload?: () => Promise<boolean>;
  /** Runs an audited, server-owned monitoring action and refreshes state. */
  monitor?: (action: MonitoringActionName, payload: Record<string, unknown>, successMessage?: string) => Promise<boolean>;
  /** Opens the product catalogue focused on one product (notification links). */
  focusProductId?: string | null;
  /** Inventory tab to open on the next visit (dashboard shortcuts). */
  inventoryTab?: string | null;
  syncStatus?: "saved" | "saving" | "error";
};

/* =========================================================
   GENERIC HELPERS
   ========================================================= */

export const EPS = 0.0005;
export const DB_KEY = "pids-db-v2";
export const USER_KEY = "pids-current-user-v2";

export const pad = (n: number) => String(n).padStart(2, "0");
export const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
export const nowIso = () => new Date().toISOString();
export const makeId = (prefix = "id") => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
export const num = (v: string | number) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
export const round3 = (n: number) => Math.round(n * 1000) / 1000;
export const money = (n: number) => `৳${n.toLocaleString("en-BD", { maximumFractionDigits: 2 })}`;
export const fail = (db: Db, error: string): Result => ({ db, error });

export function upd<T extends { id: string }>(arr: T[], id: string, patch: Partial<T>): T[] {
  return arr.map((x) => (x.id === id ? { ...x, ...patch } : x));
}

const ALL_PERMS = PERMS.map((p) => p[0]) as Perm[];

export const DEFAULT_PERMS: Record<Role, Perm[]> = {
  "Super Admin": ALL_PERMS,
  "Sub Admin": ALL_PERMS,
  Manager: ["product.manage", "stock.receive", "stock.issue", "stock.adjust", "return.manage", "vendor.manage", "employee.manage", "asset.manage", "report.view"],
  Receptionist: ["stock.receive", "stock.issue", "return.manage", "report.view"],
};

export function seedDb(): Db {
  const d = todayStr();
  const base = { createdAt: d, updatedAt: d, phone: "", email: "", manager: "", logo: "" };
  const pBase = {
    intendedFor: "General" as Audience, packUnit: "Carton", packSize: 0, unitWeightKg: 0, vendorId: "", image: "",
    status: "Active" as ActiveState, createdAt: d,
  };
  const products: Product[] = [
    { ...pBase, id: "p-1", code: "ST-001", name: "A4 Paper", category: "Stationery", itemType: "Consumable", baseUnit: "Ream", packSize: 5, unitWeightKg: 2.5, minStock: 10, unitCost: 350, vendorId: "v-1", location: "Main Store", updatedAt: d },
    { ...pBase, id: "p-2", code: "IT-001", name: "Office Laptop", category: "IT Equipment", itemType: "Reusable Asset", baseUnit: "Piece", minStock: 2, unitCost: 65000, vendorId: "v-2", location: "IT Store", updatedAt: d },
    { ...pBase, id: "p-3", code: "GF-001", name: "Corporate Mug", category: "Gift Items", itemType: "Consumable", intendedFor: "Guest", baseUnit: "Piece", packSize: 24, unitWeightKg: 0.35, minStock: 25, unitCost: 180, vendorId: "v-1", location: "Main Store", updatedAt: d },
  ];
  const openQty: Record<string, number> = { "p-1": 50, "p-2": 5, "p-3": 12 };
  return {
    users: [
      { id: "u-1", name: "MD / Super Admin", role: "Super Admin", employeeId: "", active: true, backupAccess: true, createdBy: "System", createdAt: d },
      { id: "u-2", name: "Sub Admin (Demo)", role: "Sub Admin", employeeId: "", active: true, backupAccess: false, createdBy: "MD / Super Admin", createdAt: d },
      { id: "u-3", name: "Manager (Demo)", role: "Manager", employeeId: "", active: true, backupAccess: false, createdBy: "MD / Super Admin", createdAt: d },
      { id: "u-4", name: "Receptionist (Demo)", role: "Receptionist", employeeId: "", active: true, backupAccess: false, createdBy: "MD / Super Admin", createdAt: d },
    ],
    perms: DEFAULT_PERMS,
    companies: [
      { ...base, id: "c-1", name: "RC Property Development Limited", code: "RCPD", type: "Property Development", officeCategory: "Corporate Office", location: "Gulshan, Dhaka", address: "Gulshan, Dhaka, Bangladesh", status: "Active" },
      { ...base, id: "c-2", name: "RC Holdings Limited", code: "RCHL", type: "Holdings", officeCategory: "Corporate Office", location: "Dhaka", address: "Dhaka, Bangladesh", status: "Active" },
      { ...base, id: "c-3", name: "RC Maya Kanon", code: "RCMK", type: "Property Development", officeCategory: "Sales Office", location: "Dhaka", address: "Dhaka, Bangladesh", status: "Active" },
      { ...base, id: "c-4", name: "RC Rivery Village", code: "RCRV", type: "Property Development", officeCategory: "Sales Office", location: "Dhaka", address: "Dhaka, Bangladesh", status: "Inactive" },
    ],
    departments: [
      { id: "d-1", companyId: "c-1", code: "RCPD-ADM", name: "Administration", head: "", status: "Active" },
      { id: "d-2", companyId: "c-1", code: "RCPD-AF", name: "Accounts & Finance", head: "", status: "Active" },
      { id: "d-3", companyId: "c-2", code: "RCHL-HR", name: "Human Resources", head: "", status: "Active" },
    ],
    employees: [
      { id: "e-1", empId: "EMP-001", name: "Demo Employee", companyId: "c-1", departmentId: "d-1", designation: "Executive", joiningDate: d, phone: "", email: "", photo: "", status: "Active", leftDate: "", clearanceNote: "", transfers: [] },
    ],
    vendors: [
      { id: "v-1", name: "Sample Stationery Ltd.", contact: "", phone: "", email: "", address: "", notes: "", status: "Active" },
      { id: "v-2", name: "Demo Technology Ltd.", contact: "", phone: "", email: "", address: "", notes: "", status: "Active" },
    ],
    products,
    receipts: [], issues: [], returns: [], adjustments: [], damages: [], assets: [],
    ledger: products.map((p) => led(p.id, "Opening", openQty[p.id], `OPEN-${p.code}`, "Opening stock", "System", "Initial opening balance", d)),
    approvals: [], audit: [], counters: {},
    stockMonitoring: [], stockNotifications: [],
    settings: {
      // Issuing is done by the receptionist without approval (owner decision, Dec 2026).
      approvals: { receipt: false, issue: false, adjustment: true, vendorReturn: true, userDeactivate: true },
      deadStockDays: 60, backupReminderDays: 7, lastBackupAt: "",
    },
  };
}

function arr<T>(v: T[] | undefined): T[] {
  return Array.isArray(v) ? v : [];
}

export function normalizeDb(raw: unknown): Db | null {
  // Accept either a raw state object or its JSON string form (e.g. the
  // state blob returned by GET /api/db, whose `state` field is a string).
  if (typeof raw === "string") {
    try {
      raw = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<Db>;
  // Keep every stored user field intact: company-owned logins rely on the
  // optional username/email surviving string round-trips through /api/db.
  const users = arr(r.users) as AppUser[];
  if (!users.length || !Array.isArray(r.products) || !Array.isArray(r.ledger)) return null;
  const base = seedDb();
  const removedProducts = new Set((arr(r.products) as Product[]).filter((p) => p?.removedAt).map((p) => p.id));
  return {
    users, perms: { ...base.perms, ...(r.perms ?? {}) },
    companies: arr(r.companies), departments: arr(r.departments), employees: arr(r.employees), vendors: arr(r.vendors),
    // Deleted (never-used) products stay on the server but are hidden, with their opening entry.
    products: (arr(r.products) as Product[]).filter((p) => !p?.removedAt), receipts: arr(r.receipts), issues: arr(r.issues), returns: arr(r.returns),
    // Deleted assets stay on the server (it never drops records) but are hidden from the app.
    adjustments: arr(r.adjustments), damages: arr(r.damages), assets: (arr(r.assets) as Asset[]).filter((a) => !a?.removedAt),
    ledger: (arr(r.ledger) as LedgerEntry[]).filter((e) => !removedProducts.has(e?.productId)),
    approvals: arr(r.approvals), audit: arr(r.audit), counters: r.counters ?? {},
    stockMonitoring: arr(r.stockMonitoring),
    stockNotifications: arr(r.stockNotifications),
    clients: arr(r.clients),
    settings: { ...base.settings, ...(r.settings ?? {}), approvals: { ...base.settings.approvals, ...(r.settings?.approvals ?? {}) } },
  };
}

/* =========================================================
   PURE HELPERS
   ========================================================= */

export function withNo(db: Db, prefix: string): { db: Db; no: string } {
  const n = (db.counters[prefix] ?? 0) + 1;
  return {
    db: { ...db, counters: { ...db.counters, [prefix]: n } },
    no: `${prefix}-${new Date().getFullYear()}-${String(n).padStart(4, "0")}`,
  };
}

export function led(
  productId: string, type: LedgerType, qty: number, ref: string, party: string, by: string, note: string, date = todayStr()
): LedgerEntry {
  return { id: makeId("l"), at: nowIso(), date, productId, type, qty, ref, party, by, note };
}

export function stockMap(ledger: LedgerEntry[]): Record<string, number> {
  const m: Record<string, number> = {};
  for (const e of ledger) m[e.productId] = round3((m[e.productId] ?? 0) + e.qty);
  return m;
}

export const pname = (db: Db, id: string) => db.products.find((p) => p.id === id)?.name ?? "Unknown product";

export function packText(p: Product, qty: number) {
  if (!p.packSize || p.packSize <= 0) return `${qty} ${p.baseUnit}`;
  const packs = Math.floor(qty / p.packSize + EPS);
  const loose = round3(qty - packs * p.packSize);
  return `${qty} ${p.baseUnit} (${packs} ${p.packUnit}${loose ? ` + ${loose} loose` : ""})`;
}

export const weightOf = (p: Product, qty: number) => (p.unitWeightKg > 0 ? Math.round(qty * p.unitWeightKg * 100) / 100 : 0);

export function recipientLabel(db: Db, i: Issue): string {
  const e = db.employees.find((x) => x.id === i.employeeId);
  const d = db.departments.find((x) => x.id === i.departmentId);
  if (i.recipientType === "Employee") return e ? `${e.name} (${e.empId})` : "Unknown employee";
  if (i.recipientType === "Department") return `${d?.name ?? "Unknown department"}${e ? ` · custodian ${e.name}` : ""}`;
  if (i.recipientType === "Office") {
    const office = db.companies.find((c) => c.id === i.officeId);
    const dept = i.departmentId ? db.departments.find((x) => x.id === i.departmentId) : undefined;
    const officeName = office ? `${office.code} — ${office.name}` : "Unknown office";
    const deptName = dept ? dept.name : "";
    const parts: string[] = [officeName];
    if (deptName) parts.push(`Dept: ${deptName}`);
    // Responsible person is stored in recipientName for Office type
    if (i.recipientName) parts.push(`RP: ${i.recipientName}`);
    return parts.join(" · ");
  }
  return `${i.recipientName}${i.recipientOrg ? ` (${i.recipientOrg})` : ""}`;
}

export function lowStock(db: Db, stock: Record<string, number>) {
  return db.products.filter((p) => p.status === "Active" && (stock[p.id] ?? 0) <= p.minStock);
}

export function deadStock(db: Db, stock: Record<string, number>) {
  const limit = db.settings.deadStockDays;
  const now = Date.now();
  return db.products
    .filter((p) => p.status === "Active" && (stock[p.id] ?? 0) > 0)
    .map((p) => {
      const entries = db.ledger.filter((e) => e.productId === p.id);
      const lastIssue = entries.filter((e) => e.type === "Issue").reduce((m, e) => (e.date > m ? e.date : m), "");
      const first = entries.reduce((m, e) => (!m || e.date < m ? e.date : m), "") || p.createdAt;
      const ref = lastIssue || first;
      const days = Math.floor((now - new Date(`${ref}T00:00:00`).getTime()) / 86400000);
      return { product: p, days, lastIssue };
    })
    .filter((x) => x.days >= limit);
}

/** Open (not returned / lost) issue lines held by an employee. */
export function employeePossession(db: Db, employeeId: string) {
  const rows: { issue: Issue; idx: number; line: IssueLine; product?: Product; open: number }[] = [];
  db.issues
    .filter((i) => i.employeeId === employeeId && (i.status === "Awaiting Acknowledgement" || i.status === "Completed"))
    .forEach((issue) =>
      issue.lines.forEach((line, idx) => {
        const open = round3(line.qty - line.returnedQty - line.lostQty);
        if (open > EPS) rows.push({ issue, idx, line, product: db.products.find((p) => p.id === line.productId), open });
      })
    );
  return rows;
}

export function vendorReturnValue(db: Db, r: ReturnDoc) {
  const receipt = db.receipts.find((x) => x.id === r.receiptId);
  return r.lines.reduce((s, l) => s + l.qty * (receipt?.lines.find((x) => x.productId === l.productId)?.unitPrice ?? 0), 0);
}

export function vendorStats(db: Db, vendorId: string) {
  const rec = db.receipts.filter((r) => r.vendorId === vendorId && r.status === "Received");
  const rows = new Map<string, { qty: number; value: number; last: number; returned: number }>();
  rec.forEach((r) =>
    r.lines.forEach((l) => {
      const x = rows.get(l.productId) ?? { qty: 0, value: 0, last: 0, returned: 0 };
      x.qty += l.qty;
      x.value += l.qty * l.unitPrice;
      x.last = l.unitPrice || x.last;
      rows.set(l.productId, x);
    })
  );
  let returnedValue = 0;
  let credited = 0;
  db.returns
    .filter((r) => r.source === "Vendor" && r.vendorId === vendorId && (r.status === "Returned to Vendor" || r.status === "Credited"))
    .forEach((r) => {
      returnedValue += vendorReturnValue(db, r);
      credited += r.creditAmount;
      r.lines.forEach((l) => {
        const x = rows.get(l.productId);
        if (x) x.returned += l.qty;
      });
    });
  const purchased = round3(rec.reduce((s, r) => s + r.lines.reduce((a, l) => a + l.qty * l.unitPrice, 0), 0));
  // A credited return is still a return: its value is subtracted once here and
  // the credit is subtracted once as a separate amount. Counting the return
  // again when `credited` changes would understate the payable.
  const netPayable = round3(Math.max(0, purchased - round3(returnedValue) - round3(credited)));
  return { receipts: rec.length, purchased, returnedValue: round3(returnedValue), credited: round3(credited), netPayable, rows };
}

/* =========================================================
   FINALIZERS (run when an approval is granted or no rule applies)
   ========================================================= */

function finalizeReceipt(db: Db, id: string): Result {
  const r = db.receipts.find((x) => x.id === id);
  if (!r) return fail(db, "Receipt not found.");
  if (r.status === "Received") return fail(db, "This receipt is already finalized.");
  // Guard against applying the same stock effect twice. A pending receipt
  // should never already own Receive entries, but a partially finalized
  // legacy state must not be finalized a second time.
  const alreadyReceived = new Set(
    db.ledger.filter((e) => e.type === "Receive" && e.ref === r.no).map((e) => e.productId)
  );
  if (r.lines.some((l) => alreadyReceived.has(l.productId))) {
    return fail(db, "This receipt already has stock entries and cannot be received again.");
  }
  const office = r.source === "Office";
  const vendor = office ? "Existing office stock" : db.vendors.find((v) => v.id === r.vendorId)?.name ?? "Vendor";
  const note = office ? r.notes || "Already in the office" : `Challan ${r.challanNo || "-"} / Invoice ${r.invoiceNo || "-"}`;
  const entries = r.lines.map((l) => led(l.productId, "Receive", l.qty, r.no, vendor, r.receivedBy, note, r.date));
  const products = db.products.map((p) => {
    const l = r.lines.find((x) => x.productId === p.id && x.unitPrice > 0);
    return l ? { ...p, unitCost: l.unitPrice } : p;
  });
  return {
    db: { ...db, products, receipts: upd(db.receipts, id, { status: "Received" }), ledger: [...db.ledger, ...entries] },
    message: `${r.no} received. Stock updated.`,
  };
}

function finalizeIssue(db: Db, id: string): Result {
  const i = db.issues.find((x) => x.id === id);
  if (!i) return fail(db, "Issue not found.");
  if (i.status !== "Pending Approval") return fail(db, "This issue is not waiting for approval.");
  const st = stockMap(db.ledger);
  for (const l of i.lines) {
    if (l.qty > (st[l.productId] ?? 0) + EPS) return fail(db, `Insufficient stock for ${pname(db, l.productId)}. Available: ${st[l.productId] ?? 0}`);
  }
  const label = recipientLabel(db, i);
  const entries = i.lines.map((l) => led(l.productId, "Issue", -l.qty, i.no, label, i.issuedBy, i.purpose || i.usage, i.date));
  const status: IssueStatus = i.employeeId ? "Awaiting Acknowledgement" : "Completed";
  return {
    db: { ...db, issues: upd(db.issues, id, { status }), ledger: [...db.ledger, ...entries] },
    message: i.employeeId ? `${i.no} issued. Waiting for the employee acknowledgement.` : `${i.no} issued.`,
  };
}

function finalizeAdjustment(db: Db, id: string): Result {
  const a = db.adjustments.find((x) => x.id === id);
  if (!a || a.status !== "Pending Approval") return fail(db, "Adjustment is not pending.");
  const p = db.products.find((x) => x.id === a.productId);
  if (!p) return fail(db, "Product not found.");
  const st = stockMap(db.ledger)[p.id] ?? 0;
  if (a.kind !== "Increase" && a.qty > st + EPS) return fail(db, "Cannot remove more than the available stock.");
  const type: LedgerType = a.kind === "Damage" ? "Damage" : a.kind === "Loss" ? "Loss" : "Adjustment";
  const signed = a.kind === "Increase" ? a.qty : -a.qty;
  const dmg: Damage[] =
    a.kind === "Damage" || a.kind === "Loss"
      ? [{ id: makeId("dm"), date: a.date, productId: p.id, qty: a.qty, kind: a.kind, source: "Stock", employeeId: "", reference: a.no, reason: a.reason, by: a.by, value: a.qty * p.unitCost }]
      : [];
  return {
    db: {
      ...db,
      adjustments: upd(db.adjustments, id, { status: "Applied" }),
      damages: [...db.damages, ...dmg],
      ledger: [...db.ledger, led(p.id, type, signed, a.no, a.kind, a.by, a.reason, a.date)],
    },
    message: `${a.no} applied.`,
  };
}

function finalizeVendorReturn(db: Db, id: string): Result {
  const r = db.returns.find((x) => x.id === id);
  if (!r || r.status !== "Pending Approval") return fail(db, "Vendor return is not pending.");
  const st = stockMap(db.ledger);
  for (const l of r.lines) {
    if (l.qty > (st[l.productId] ?? 0) + EPS) return fail(db, `Stock of ${pname(db, l.productId)} is lower than the return quantity.`);
  }
  const vendor = db.vendors.find((v) => v.id === r.vendorId)?.name ?? "Vendor";
  const entries = r.lines.map((l) => led(l.productId, "Vendor Return", -l.qty, r.no, vendor, r.receivedBy, `${l.condition}: ${r.reason}`, r.date));
  return {
    db: { ...db, returns: upd(db.returns, id, { status: "Returned to Vendor" }), ledger: [...db.ledger, ...entries] },
    message: `${r.no} returned to the vendor. Stock reduced.`,
  };
}

function finalizeUserDeactivate(db: Db, id: string): Result {
  const u = db.users.find((x) => x.id === id);
  if (!u) return fail(db, "User not found.");
  if (u.role === "Super Admin" && db.users.filter((x) => x.role === "Super Admin" && x.active).length <= 1) {
    return fail(db, "The last active Super Admin cannot be deactivated.");
  }
  return { db: { ...db, users: upd(db.users, id, { active: false }) }, message: `${u.name} deactivated. History is preserved.` };
}

const FINALIZERS: Record<ApprovalKind, (db: Db, id: string) => Result> = {
  receipt: finalizeReceipt, issue: finalizeIssue, adjustment: finalizeAdjustment,
  vendorReturn: finalizeVendorReturn, userDeactivate: finalizeUserDeactivate,
};

function rejectDoc(db: Db, ap: Approval): Db {
  switch (ap.kind) {
    case "receipt": return { ...db, receipts: upd(db.receipts, ap.refId, { status: "Rejected" }) };
    case "issue": return { ...db, issues: upd(db.issues, ap.refId, { status: "Rejected" }) };
    case "adjustment": return { ...db, adjustments: upd(db.adjustments, ap.refId, { status: "Rejected" }) };
    case "vendorReturn": return { ...db, returns: upd(db.returns, ap.refId, { status: "Rejected" }) };
    default: return db;
  }
}

/** Finalizes immediately (Super Admin / no rule) or queues an approval request. */
export function routeApproval(db: Db, user: AppUser, kind: ApprovalKind, refId: string, title: string, detail: string): Result {
  if (user.role === "Super Admin" || !db.settings.approvals[kind]) return FINALIZERS[kind](db, refId);
  const ap: Approval = {
    id: makeId("ap"), kind, refId, title, detail, requestedBy: user.id, requestedByName: user.name, requestedAt: nowIso(),
    status: "Pending", decidedBy: "", decidedAt: "", comment: "",
  };
  return { db: { ...db, approvals: [ap, ...db.approvals] }, message: `${title} submitted for approval.` };
}

export function decideApproval(
  db: Db, id: string, decision: "Approved" | "Rejected", actor: AppUser, canApprove: boolean, comment: string
): Result {
  const ap = db.approvals.find((a) => a.id === id);
  if (!ap || ap.status !== "Pending") return fail(db, "This request is no longer pending.");
  if (!canApprove) return fail(db, "You do not have approval authority.");
  if (ap.requestedBy === actor.id) return fail(db, "You cannot decide your own request (separation of duties).");
  if (decision === "Rejected" && !comment.trim()) return fail(db, "Add a comment when rejecting a request.");
  let next = db;
  if (decision === "Approved") {
    const r = FINALIZERS[ap.kind](db, ap.refId);
    if (r.error) return r;
    next = r.db;
  } else {
    next = rejectDoc(db, ap);
  }
  return {
    db: { ...next, approvals: upd(next.approvals, id, { status: decision, decidedBy: actor.name, decidedAt: nowIso(), comment: comment.trim() }) },
    message: `Request ${decision.toLowerCase()}.`,
  };
}

/* =========================================================
   PUBLIC OPERATIONS (create/receive/issue/return/adjust)
   ========================================================= */

export function createReceipt(
  db: Db, user: AppUser,
  f: { vendorId: string; date: string; invoiceNo: string; challanNo: string; challanImage: string; receivedBy: string; destination: string; notes: string; lines: ReceiptLine[]; source?: ReceiptSource }
): Result {
  const source: ReceiptSource = f.source ?? "Vendor";
  if (source === "Vendor") {
    if (!f.vendorId) return fail(db, "Select a vendor, or choose \"Already in the office\" for stock you already have.");
    if (!db.vendors.some((v) => v.id === f.vendorId)) return fail(db, "The selected vendor does not exist.");
  } else {
    // Stock already in the office has no supplier paperwork.
    f = { ...f, vendorId: "", invoiceNo: "", challanNo: "" };
  }
  if (!f.receivedBy.trim()) return fail(db, "Enter who received the goods.");
  if (!f.lines.length || f.lines.some((l) => !l.productId || !(l.qty > 0))) return fail(db, "Add at least one product with a quantity above zero.");
  if (f.lines.some((l) => l.unitPrice < 0)) return fail(db, "Unit price cannot be negative.");
  if (f.lines.some((l) => !db.products.some((p) => p.id === l.productId))) return fail(db, "One of the selected products does not exist.");
  if (new Set(f.lines.map((l) => l.productId)).size !== f.lines.length) return fail(db, "Each product can appear only once per receipt.");
  // The challan number is optional, but when given it must not be recorded twice for the same vendor.
  const dup = Boolean(f.challanNo.trim()) && db.receipts.some(
    (r) => r.vendorId === f.vendorId && r.challanNo.trim().toLowerCase() === f.challanNo.trim().toLowerCase() && r.status !== "Rejected" && r.status !== "Cancelled"
  );
  if (dup) return fail(db, "This challan number is already recorded for this vendor.");
  const { db: d1, no } = withNo(db, "GRN");
  const doc: Receipt = {
    id: makeId("rc"), no, ...f, source, invoiceNo: f.invoiceNo.trim(), challanNo: f.challanNo.trim(),
    receivedBy: f.receivedBy.trim(), status: "Pending Approval", createdBy: user.name,
  };
  const what = source === "Office" ? "existing office stock" : doc.challanNo ? `challan ${doc.challanNo}` : "no challan";
  return routeApproval({ ...d1, receipts: [doc, ...d1.receipts] }, user, "receipt", doc.id, `Receipt ${no}`, `${f.lines.length} product line(s), ${what}`);
}

/**
 * Cancels a received receipt entered by mistake: the received quantities are
 * taken back out of stock. Refused when some of that stock was already given
 * out (stock would go below zero), so issued records are never contradicted.
 */
export function cancelReceipt(db: Db, id: string, by: string, reason: string): Result {
  const r = db.receipts.find((x) => x.id === id);
  if (!r) return fail(db, "Receipt not found.");
  if (r.status !== "Received") return fail(db, `Only a received receipt can be cancelled (this one is ${r.status}).`);
  const why = reason.trim();
  if (!why) return fail(db, "Give a reason for cancelling (e.g. wrong quantity entered).");
  const stock = stockMap(db.ledger);
  for (const l of r.lines) {
    const have = stock[l.productId] ?? 0;
    if (have + EPS < l.qty) {
      return fail(db, `Cannot cancel: only ${round3(have)} of the ${l.qty} ${pname(db, l.productId)} received are still in stock (the rest was already given out). Record a stock adjustment instead.`);
    }
  }
  const date = todayStr();
  const entries = r.lines.map((l) => led(l.productId, "Receipt Cancelled", -l.qty, r.no, "Receipt cancelled", by, why, date));
  return {
    db: {
      ...db,
      receipts: upd(db.receipts, id, { status: "Cancelled", cancelledAt: nowIso(), cancelledBy: by, cancelReason: why }),
      ledger: [...db.ledger, ...entries],
    },
    message: `${r.no} cancelled. Received quantities were taken back out of stock.`,
  };
}

/** Suggested product code from the name: first 3 letters + next number ("Mug" -> "MUG-001"). */
export function nextProductCode(db: Db, name: string): string {
  const prefix = (name.toUpperCase().replace(/[^A-Z]/g, "") + "PRD").slice(0, 3);
  const pattern = new RegExp("^" + prefix + "-(\\d+)$", "i");
  const highest = db.products.reduce((max, p) => {
    const m = pattern.exec(p.code.trim());
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0);
  return prefix + "-" + String(highest + 1).padStart(3, "0");
}

/** An existing product with the same name (spacing and capitals ignored), if any. */
export function findProductByName(db: Db, name: string, exceptId?: string): Product | undefined {
  const key = name.trim().replace(/\s+/g, " ").toLowerCase();
  if (!key) return undefined;
  return db.products.find((p) => p.id !== exceptId && p.name.trim().replace(/\s+/g, " ").toLowerCase() === key);
}

export function createIssue(
  db: Db, user: AppUser,
  f: {
    recipientType: RecipientType; usage: Usage; employeeId: string; departmentId: string; officeId: string; responsiblePersonId?: string; recipientName: string; recipientOrg: string;
    event: string; purpose: string; date: string; issuedBy: string; handover: "Direct" | "Intermediary"; intermediary: string; notes: string;
    lines: { productId: string; qty: number }[]; clientId?: string;
  }
): Result {
  // Client gifts made from the form are tied to the client list; the name and
  // organization are copied so reports and labels work without a lookup.
  // Without a clientId the older free-text recipient behaviour still applies.
  let client: Client | undefined;
  if (f.recipientType === "Client" && f.clientId) {
    client = (db.clients ?? []).find((c) => c.id === f.clientId);
    if (!client || client.status !== "Active") return fail(db, "Select an active client from the list, or add a new one.");
    f = { ...f, recipientName: client.name, recipientOrg: client.organization };
  }
  if (!f.lines.length || f.lines.some((l) => !l.productId || !(l.qty > 0))) return fail(db, "Add at least one product with a quantity above zero.");
  if (new Set(f.lines.map((l) => l.productId)).size !== f.lines.length) return fail(db, "Each product can appear only once per distribution.");
  if (f.handover === "Intermediary" && !f.intermediary.trim()) return fail(db, "Enter the intermediary's name.");
  const emp = db.employees.find((e) => e.id === f.employeeId);
  if (f.recipientType === "Employee" && (!emp || emp.status !== "Active")) return fail(db, "Select an active employee.");
  if (f.recipientType === "Department" && !db.departments.some((d) => d.id === f.departmentId)) return fail(db, "Select a department or office.");
  if (f.recipientType === "Office") {
    if (!f.officeId) return fail(db, "Select an office.");
    if (!db.companies.some((c) => c.id === f.officeId)) return fail(db, "Select a valid office.");
  }
  if (!["Employee", "Department", "Office"].includes(f.recipientType) && !f.recipientName.trim()) return fail(db, "Enter the recipient name.");
  const st = stockMap(db.ledger);
  for (const l of f.lines) {
    const p = db.products.find((x) => x.id === l.productId);
    if (!p || p.status !== "Active") return fail(db, "Select active products only.");
    if (l.qty > (st[l.productId] ?? 0) + EPS) return fail(db, `Insufficient stock for ${p.name}. Available: ${st[l.productId] ?? 0} ${p.baseUnit}`);
  }
  const usage: Usage = f.recipientType === "Employee" ? f.usage : f.recipientType === "Department" || f.recipientType === "Office" ? "Office" : "Gift";
  let employeeId = "";
  let departmentId = "";
  let officeId = "";
  let responsiblePersonName = "";
  if (f.recipientType === "Employee") {
    employeeId = f.employeeId;
  } else if (f.recipientType === "Department") {
    departmentId = f.departmentId;
    employeeId = (emp ? f.employeeId : "");
  } else if (f.recipientType === "Office") {
    officeId = f.officeId || "";
    // When Office is selected, departmentId is optional; if a department is chosen within the office,
    // we store it. For now, departmentId stays as provided.
    employeeId = "";
    // Set responsible person name from the selected employee
    if (f.responsiblePersonId) {
      const rp = db.employees.find((e) => e.id === f.responsiblePersonId);
      responsiblePersonName = rp ? `${rp.empId} — ${rp.name}` : "";
    }
  }
  const { db: d1, no } = withNo(db, "ISS");
  const doc: Issue = {
    id: makeId("is"), no, date: f.date || todayStr(), recipientType: f.recipientType, usage, employeeId,
    departmentId: f.recipientType === "Department" ? f.departmentId : f.recipientType === "Office" ? f.departmentId : "",
    officeId: f.recipientType === "Office" ? f.officeId : "",
    responsiblePersonId: f.recipientType === "Office" ? f.responsiblePersonId : undefined,
    recipientName: f.recipientType === "Office" ? responsiblePersonName : f.recipientName.trim(),
    recipientOrg: f.recipientOrg.trim(), event: f.event.trim(), purpose: f.purpose.trim(),
    lines: f.lines.map((l) => ({ productId: l.productId, qty: l.qty, unitCost: db.products.find((p) => p.id === l.productId)?.unitCost ?? 0, returnedQty: 0, lostQty: 0 })),
    // Always the signed-in account, so the record shows exactly who issued it.
    issuedBy: user.name, handover: f.handover, intermediary: f.handover === "Intermediary" ? f.intermediary.trim() : "",
    notes: f.notes.trim(), status: "Pending Approval", pin: employeeId ? String(1000 + Math.floor(Math.random() * 9000)) : "",
    ackAt: "", ackBy: "", createdBy: user.name,
    ...(client ? { clientId: client.id } : {}),
  };
  return routeApproval({ ...d1, issues: [doc, ...d1.issues] }, user, "issue", doc.id, `Distribution ${no}`, `${recipientLabel(d1, doc)} · ${doc.lines.length} product line(s) · ${usage}`);
}

export function acknowledgeIssue(db: Db, id: string, pin: string): Result {
  const i = db.issues.find((x) => x.id === id);
  if (!i || i.status !== "Awaiting Acknowledgement") return fail(db, "Nothing to acknowledge.");
  if (pin.trim() !== i.pin) return fail(db, "Incorrect acknowledgement PIN.");
  const by = db.employees.find((e) => e.id === i.employeeId)?.name ?? "Employee";
  return { db: { ...db, issues: upd(db.issues, id, { status: "Completed", ackAt: nowIso(), ackBy: by }) }, message: "Receipt acknowledged by the employee." };
}

export function reverseIssue(db: Db, id: string, by: string, reason: string): Result {
  const i = db.issues.find((x) => x.id === id);
  if (!i || i.status !== "Awaiting Acknowledgement") return fail(db, "Only issues awaiting acknowledgement can be reversed.");
  if (!reason.trim()) return fail(db, "A reason is required.");
  const label = recipientLabel(db, i);
  // Returned/lost quantities were already put back into stock (or written off)
  // by their own ledger entries. Reversing the whole issue would add them a
  // second time and leave stock permanently overstated.
  const entries = i.lines
    .map((l) => ({ l, open: round3(l.qty - l.returnedQty - l.lostQty) }))
    .filter((x) => x.open > EPS)
    .map((x) => led(x.l.productId, "Reversal", x.open, i.no, label, by, `Reversed: ${reason.trim()}`));
  return { db: { ...db, issues: upd(db.issues, id, { status: "Reversed" }), ledger: [...db.ledger, ...entries] }, message: `${i.no} reversed. Outstanding stock restored.` };
}

export function createAdjustment(
  db: Db, user: AppUser, f: { productId: string; kind: AdjKind; qty: number; reason: string; date: string }
): Result {
  const p = db.products.find((x) => x.id === f.productId);
  if (!p) return fail(db, "Select a product.");
  if (!(f.qty > 0)) return fail(db, "Quantity must be above zero.");
  if (!f.reason.trim()) return fail(db, "A reason is required.");
  if (f.kind !== "Increase" && f.qty > (stockMap(db.ledger)[p.id] ?? 0) + EPS) return fail(db, "Cannot remove more than the available stock.");
  const { db: d1, no } = withNo(db, "ADJ");
  const doc: Adjustment = { id: makeId("ad"), no, date: f.date || todayStr(), productId: p.id, kind: f.kind, qty: f.qty, reason: f.reason.trim(), by: user.name, status: "Pending Approval" };
  return routeApproval({ ...d1, adjustments: [doc, ...d1.adjustments] }, user, "adjustment", doc.id, `${f.kind} ${no}`, `${f.qty} ${p.baseUnit} · ${p.name}`);
}

export function createStockTake(db: Db, user: AppUser, counts: { productId: string; counted: number }[]): Result {
  const st = stockMap(db.ledger);
  const diffs = counts
    .filter((c) => c.counted >= 0 && Math.abs(round3(c.counted - (st[c.productId] ?? 0))) > EPS)
    .map((c) => ({ ...c, system: st[c.productId] ?? 0 }));
  if (!diffs.length) return fail(db, "No differences found. Enter counted quantities that differ from the system.");
  let cur = db;
  for (const d of diffs) {
    const diff = round3(d.counted - d.system);
    const r = createAdjustment(cur, user, {
      productId: d.productId, kind: diff > 0 ? "Increase" : "Decrease", qty: Math.abs(diff),
      reason: `Stock take: counted ${d.counted}, system ${d.system}`, date: todayStr(),
    });
    if (r.error) return r;
    cur = r.db;
  }
  return { db: cur, message: `Stock take submitted: ${diffs.length} difference(s).` };
}

/* =========================================================
   PRODUCT CRUD (pure operations with server-side validation)
   ========================================================= */

type ProductForm = {
  code: string; name: string; category: string; itemType: ItemType; intendedFor: Audience;
  baseUnit: string; packUnit: string; packSize: number; unitWeightKg: number;
  minStock: number; unitCost: number; vendorId: string; location: string;
  status: ActiveState; image: string; midStock?: number;
};

/** Units measured continuously; every other unit is counted in whole numbers. */
export const isMeasuredUnit = (unit: string) => unit === "Kg" || unit === "Liter";

function normalizeProductForm(f: ProductForm): ProductForm {
  const baseUnit = f.baseUnit;
  return {
    code: f.code.trim().toUpperCase(),
    name: f.name.trim().replace(/\s+/g, " "),
    category: f.category.trim().replace(/\s+/g, " ") || "General",
    itemType: f.itemType,
    intendedFor: f.intendedFor,
    baseUnit,
    packUnit: f.packUnit,
    packSize: Math.max(0, f.packSize),
    // A product counted in kilograms weighs exactly 1 kg per unit.
    unitWeightKg: baseUnit === "Kg" ? 1 : Math.max(0, f.unitWeightKg),
    minStock: Math.max(0, f.minStock),
    midStock: Math.max(0, f.midStock ?? 0),
    unitCost: Math.max(0, f.unitCost),
    vendorId: f.vendorId,
    location: f.location.trim(),
    status: f.status,
    image: f.image,
  };
}

export type ProductIdentityField = "code" | "name";

/** Missing or duplicate product code / name, per field (spacing and capitals ignored). */
export function productIdentityErrors(
  db: Db, f: { code: string; name: string }, exceptId?: string | null,
): Partial<Record<ProductIdentityField, string>> {
  const errors: Partial<Record<ProductIdentityField, string>> = {};
  const code = f.code.trim().toUpperCase();
  const others = db.products.filter((p) => p.id !== exceptId && !p.removedAt);
  if (!code) errors.code = "Product code is required.";
  else if (code.length > 30) errors.code = "Product code must be 30 characters or fewer.";
  else {
    const taken = others.find((p) => p.code.trim().toLowerCase() === code.toLowerCase());
    if (taken) errors.code = `Code ${code} is already used by ${taken.name}.`;
  }
  const name = f.name.trim().replace(/\s+/g, " ");
  if (!name) errors.name = "Product name is required.";
  else if (name.length > 120) errors.name = "Product name must be 120 characters or fewer.";
  else {
    const taken = others.find((p) => p.name.trim().replace(/\s+/g, " ").toLowerCase() === name.toLowerCase());
    if (taken) errors.name = `A product named "${taken.name}" already exists (code ${taken.code}).`;
  }
  return errors;
}

/** Stock alert level: "min" at/below minimum (red), "mid" at/below the mid level (amber), else "ok". */
export function stockLevel(p: Pick<Product, "minStock" | "midStock">, qty: number): "min" | "mid" | "ok" {
  if (qty <= p.minStock) return "min";
  if ((p.midStock ?? 0) > 0 && qty <= (p.midStock ?? 0)) return "mid";
  return "ok";
}

export type StockAlert = { product: Product; qty: number; level: "min" | "mid" };

/** Active products at or below their minimum or mid stock level, most urgent first. */
export function stockAlerts(db: Db, stock: Record<string, number>): StockAlert[] {
  return db.products
    .filter((p) => p.status === "Active" && !p.removedAt)
    .map((p) => ({ product: p, qty: stock[p.id] ?? 0, level: stockLevel(p, stock[p.id] ?? 0) }))
    .filter((a): a is StockAlert => a.level !== "ok")
    .sort((a, b) => (a.level === b.level ? a.qty - b.qty : a.level === "min" ? -1 : 1));
}

/** Why a product cannot be deleted, or null when it was never used (only an opening balance). */
export function productDeleteBlocker(db: Db, p: Product): string | null {
  const used =
    db.receipts.some((r) => r.lines.some((l) => l.productId === p.id)) ||
    db.issues.some((i) => i.lines.some((l) => l.productId === p.id)) ||
    db.returns.some((r) => r.lines.some((l) => l.productId === p.id)) ||
    db.adjustments.some((a) => a.productId === p.id) ||
    db.damages.some((d) => d.productId === p.id) ||
    db.ledger.some((e) => e.productId === p.id && e.type !== "Opening");
  return used ? `${p.name} has been received, issued or adjusted, so its history must be kept. Deactivate it instead.` : null;
}

/** Deletes a never-used product created by mistake (hidden everywhere; the server keeps the record). */
export function deleteProduct(db: Db, id: string, by: string, reason: string): Result {
  const p = db.products.find((x) => x.id === id && !x.removedAt);
  if (!p) return fail(db, "Product not found.");
  const blocker = productDeleteBlocker(db, p);
  if (blocker) return fail(db, blocker);
  const why = reason.trim();
  if (!why) return fail(db, "Give a reason for deleting (e.g. created twice by mistake).");
  return {
    db: { ...db, products: upd(db.products, id, { removedAt: nowIso(), removedBy: by, removedReason: why, status: "Inactive", updatedAt: todayStr() }) },
    message: `${p.name} deleted.`,
  };
}

/** Reuses an existing category's spelling so "stationery" and "Stationery" stay one category. */
function canonicalCategory(db: Db, category: string) {
  return db.products.map((p) => p.category).find((c) => c.toLowerCase() === category.toLowerCase()) ?? category;
}

/** Rules shared by create and update. Returns an error message, or null when valid. */
function productFormError(db: Db, data: ProductForm, existing?: Product): string | null {
  // The form shows detailed per-field messages (productIdentityErrors); these short
  // messages are the stable API contract for other callers.
  const identity = productIdentityErrors(db, data, existing?.id);
  if (!data.code || !data.name) return "Product code and name are required.";
  if (identity.code) return identity.code.startsWith("Code ") ? "This product code already exists." : identity.code;
  if (identity.name) return identity.name;
  if (!data.baseUnit.trim()) return "Base unit is required.";
  const nums: [string, number][] = [["Units per pack", data.packSize], ["Weight per unit", data.unitWeightKg], ["Minimum stock alert", data.minStock], ["Mid stock alert", data.midStock ?? 0], ["Unit cost", data.unitCost]];
  for (const [label, value] of nums) if (!Number.isFinite(value) || value < 0) return `${label} must be zero or more.`;
  // Every product is packed in units of at least 1 (older products created with 0 may keep it).
  if (data.packSize < 1 && !(existing && existing.packSize === data.packSize)) return "Units per pack must be at least 1.";
  if (data.packSize > 0 && !isMeasuredUnit(data.baseUnit) && !Number.isInteger(data.packSize)) {
    return `Units per pack must be a whole number of ${data.baseUnit}.`;
  }
  if ((data.midStock ?? 0) > 0 && (data.midStock ?? 0) <= data.minStock) {
    return "The mid stock alert must be higher than the minimum stock alert (or 0 to turn it off).";
  }
  if (data.vendorId) {
    const vendor = db.vendors.find((v) => v.id === data.vendorId);
    if (!vendor) return "The selected vendor does not exist.";
    // A product may keep a vendor that was deactivated later, but new links need an active vendor.
    if (vendor.status !== "Active" && existing?.vendorId !== vendor.id) return `${vendor.name} is inactive. Choose an active vendor.`;
  }
  // Changing the unit would silently change the meaning of every past quantity.
  if (existing && existing.baseUnit !== data.baseUnit && db.ledger.some((e) => e.productId === existing.id)) {
    return `The base unit cannot change after stock has moved (all history is in ${existing.baseUnit}). Create a new product instead.`;
  }
  return null;
}

export function createProduct(
  db: Db, user: AppUser,
  f: ProductForm & { openingStock: number },
): Result {
  const normalized = normalizeProductForm(f);
  const data = { ...normalized, category: canonicalCategory(db, normalized.category) };
  const error = productFormError(db, data);
  if (error) return fail(db, error);
  const opening = Math.max(0, num(f.openingStock));
  if (opening > 0 && !isMeasuredUnit(data.baseUnit) && !Number.isInteger(opening)) {
    return fail(db, `Opening stock must be a whole number of ${data.baseUnit}.`);
  }
  const p: Product = { id: makeId("p"), ...data, createdAt: todayStr(), updatedAt: todayStr() };
  return {
    db: {
      ...db,
      products: [...db.products, p],
      ledger: opening > 0
        ? [...db.ledger, led(p.id, "Opening", opening, `OPEN-${data.code}`, "Opening stock", user.name, "Initial opening balance", todayStr())]
        : db.ledger,
    },
    message: "Product created.",
  };
}

export function updateProduct(
  db: Db, id: string, f: ProductForm,
): Result {
  const existing = db.products.find((p) => p.id === id);
  if (!existing) return fail(db, "Product not found.");
  const normalized = normalizeProductForm(f);
  const data = { ...normalized, category: canonicalCategory(db, normalized.category) };
  const error = productFormError(db, data, existing);
  if (error) return fail(db, error);
  return {
    db: { ...db, products: upd(db.products, id, { ...data, updatedAt: todayStr() }) },
    message: "Product updated.",
  };
}

export function toggleProductStatus(db: Db, id: string): Result {
  const existing = db.products.find((p) => p.id === id);
  if (!existing) return fail(db, "Product not found.");
  return {
    db: { ...db, products: upd(db.products, id, { status: existing.status === "Active" ? "Inactive" : "Active", updatedAt: todayStr() }) },
    message: `Product ${existing.status === "Active" ? "deactivated" : "activated"}.`,
  };
}

/* =========================================================
   ASSET CRUD (pure operations with server-side validation)
   ========================================================= */

type AssetForm = {
  name: string; category: string; serial: string; vendorId: string; companyId: string;
  purchaseDate: string; warrantyUntil: string; cost: number; condition: string;
  notes: string; image: string;
};

function normalizeAssetForm(f: AssetForm): AssetForm {
  return {
    name: f.name.trim(),
    category: f.category.trim() || "IT Equipment",
    serial: f.serial.trim(),
    vendorId: f.vendorId,
    companyId: f.companyId,
    purchaseDate: f.purchaseDate,
    warrantyUntil: f.warrantyUntil,
    cost: Math.max(0, f.cost),
    condition: f.condition.trim() || "New",
    notes: f.notes.trim(),
    image: f.image,
  };
}

/**
 * Fixed-asset tags are independent of the legacy AST document sequence.
 * Scans saved tags as well as the counter so a stale counter can never issue a
 * duplicate tag, while all historical tags remain untouched.
 */
export function nextAssetTag(db: Db): { db: Db; tag: string } {
  const saved = db.assets.reduce((max, a) => {
    const match = /^RC-FA-(\d+)$/.exec(a.tag);
    const n = match ? Number(match[1]) : 0;
    return Number.isFinite(n) ? Math.max(max, n) : max;
  }, 0);
  const n = Math.max(Number(db.counters["RC-FA"] ?? 0), saved) + 1;
  return {
    db: { ...db, counters: { ...db.counters, "RC-FA": n } },
    tag: `RC-FA-${String(n).padStart(4, "0")}`,
  };
}

export function assetHolderLabel(db: Db, a: Asset): string {
  if (a.holderType === "Employee") {
    return db.employees.find((e) => e.id === a.employeeId)?.name ?? "Unknown employee";
  }
  if (a.holderType === "Department") {
    const dept = db.departments.find((d) => d.id === a.departmentId);
    if (!dept) return "Unknown department";
    const company = db.companies.find((c) => c.id === dept.companyId);
    return company?.code ? `${dept.name} (${company.code})` : dept.name;
  }
  if (a.holderType === "Person") return a.holderName?.trim() || "Unnamed person";
  return "Unassigned";
}

function assetEvent(
  a: Asset, action: AssetHistoryEntry["action"], by: string, note: string,
  extra: Partial<AssetHistoryEntry> = {},
): AssetHistoryEntry {
  return { date: todayStr(), action, by, note, employeeId: a.employeeId, ...extra };
}

export type AssetHolderType = "Employee" | "Department" | "Person";

type HolderTarget = {
  holderType: AssetHolderType; employeeId: string; departmentId: string; holderName: string; label: string;
};

/** holderId is an employee id, a department id, or (for "Person") the person's name. */
function resolveHolderTarget(db: Db, holderType: AssetHolderType, holderId: string): HolderTarget | string {
  if (holderType === "Person") {
    const name = holderId.trim().replace(/\s+/g, " ");
    if (name.length < 2 || name.length > 80) return "Enter the person's name (2–80 characters).";
    return { holderType, employeeId: "", departmentId: "", holderName: name, label: name };
  }
  if (holderType === "Employee") {
    const emp = db.employees.find((e) => e.id === holderId);
    if (!emp || emp.status !== "Active") return "Select an active employee.";
    return { holderType, employeeId: holderId, departmentId: "", holderName: "", label: emp.name };
  }
  const dept = db.departments.find((d) => d.id === holderId);
  if (!dept) return "Select a department or office.";
  const company = db.companies.find((c) => c.id === dept.companyId);
  return {
    holderType, employeeId: "", departmentId: holderId, holderName: "",
    label: company?.code ? `${dept.name} (${company.code})` : dept.name,
  };
}

function sameHolder(a: Asset, t: HolderTarget): boolean {
  if (a.holderType !== t.holderType) return false;
  if (t.holderType === "Person") return (a.holderName ?? "").toLowerCase() === t.holderName.toLowerCase();
  return t.holderType === "Employee" ? a.employeeId === t.employeeId : a.departmentId === t.departmentId;
}

export function createAsset(db: Db, user: AppUser, f: AssetForm): Result {
  const data = normalizeAssetForm(f);
  if (!data.name) return fail(db, "Asset name is required.");
  if (!data.serial) return fail(db, "Asset code is required.");
  if (db.assets.some((a) => a.serial.toLowerCase() === data.serial.toLowerCase())) {
    return fail(db, `Asset code ${data.serial} is already used by another asset. Enter a different code.`);
  }
  if (!data.companyId || !db.companies.some((c) => c.id === data.companyId)) {
    return fail(db, "Select a valid office.");
  }
  if (data.vendorId && !db.vendors.some((v) => v.id === data.vendorId)) {
    return fail(db, "The selected vendor does not exist.");
  }
  const { db: d1, tag } = nextAssetTag(db);
  if (d1.assets.some((a) => a.tag.toLowerCase() === tag.toLowerCase())) {
    return fail(db, `Asset tag ${tag} already exists.`);
  }
  const date = todayStr();
  const a: Asset = {
    id: makeId("as"), tag, name: data.name, category: data.category, serial: data.serial,
    vendorId: data.vendorId, companyId: data.companyId, purchaseDate: data.purchaseDate,
    warrantyUntil: data.warrantyUntil, cost: data.cost, condition: data.condition,
    status: "In Store", holderType: "None", employeeId: "", departmentId: "",
    image: data.image, notes: data.notes, discrepancy: false,
    createdAt: date, updatedAt: date,
    history: [{ date, action: "Registered", by: user.name, note: "Registered in asset store", employeeId: "" }],
  };
  return { db: { ...d1, assets: [a, ...d1.assets] }, message: `${tag} registered.` };
}

export function updateAsset(db: Db, id: string, f: AssetForm, by = ""): Result {
  const existing = db.assets.find((a) => a.id === id);
  if (!existing) return fail(db, "Asset not found.");
  const data = normalizeAssetForm(f);
  if (!data.name) return fail(db, "Asset name is required.");
  if (!data.serial) return fail(db, "Asset code is required.");
  if (db.assets.some((a) => a.id !== id && a.serial.toLowerCase() === data.serial.toLowerCase())) {
    return fail(db, `Asset code ${data.serial} is already used by another asset. Enter a different code.`);
  }
  if (!data.companyId || !db.companies.some((c) => c.id === data.companyId)) {
    return fail(db, "Select a valid office.");
  }
  if (data.vendorId && !db.vendors.some((v) => v.id === data.vendorId)) {
    return fail(db, "The selected vendor does not exist.");
  }
  return {
    db: {
      ...db,
      assets: upd(db.assets, id, {
        ...data,
        updatedAt: todayStr(),
        history: [...existing.history, assetEvent(existing, "Updated", by, "Asset profile updated")],
      }),
    },
    message: `${existing.tag}: updated.`,
  };
}

type AssetStatusChange = {
  assetId: string; status: AssetStatus; holderType?: Asset["holderType"];
  employeeId?: string; departmentId?: string; holderName?: string; by: string; note: string; condition?: string; action?: AssetHistoryEntry["action"];
};

export function changeAssetStatus(db: Db, f: AssetStatusChange): Result {
  const existing = db.assets.find((a) => a.id === f.assetId);
  if (!existing) return fail(db, "Asset not found.");
  if (existing.status === f.status) return fail(db, `Asset is already ${f.status}.`);
  const patch: Partial<Asset> = {
    status: f.status,
    holderType: f.holderType ?? "None",
    employeeId: f.employeeId ?? "",
    departmentId: f.departmentId ?? "",
    holderName: f.holderType === "Person" ? f.holderName ?? "" : "",
    condition: f.condition?.trim() || existing.condition,
    updatedAt: todayStr(),
    history: [...existing.history, assetEvent(existing, f.action ?? f.status, f.by, f.note, {
      employeeId: f.employeeId ?? "", condition: f.condition?.trim() || undefined,
    })],
  };
  return {
    db: { ...db, assets: upd(db.assets, f.assetId, patch) },
    message: `${existing.tag}: ${f.status}.`,
  };
}

export function assignAsset(
  db: Db, assetId: string, holderType: AssetHolderType, holderId: string,
  by: string, note = "",
): Result {
  const existing = db.assets.find((a) => a.id === assetId);
  if (!existing) return fail(db, "Asset not found.");
  if (existing.status !== "In Store") return fail(db, `${existing.tag} is not in store (current: ${existing.status}).`);
  const target = resolveHolderTarget(db, holderType, holderId);
  if (typeof target === "string") return fail(db, target);
  return changeAssetStatus(db, {
    assetId, status: "Assigned", holderType: target.holderType,
    employeeId: target.employeeId, departmentId: target.departmentId, holderName: target.holderName,
    by, note: note || `Assigned to ${target.label}`,
  });
}

/** Moves an already-assigned asset between holders without changing status. */
export function transferAsset(
  db: Db, assetId: string, holderType: AssetHolderType, holderId: string,
  by: string, note = "",
): Result {
  const existing = db.assets.find((a) => a.id === assetId);
  if (!existing) return fail(db, "Asset not found.");
  if (existing.status !== "Assigned") return fail(db, `${existing.tag} is not assigned (current: ${existing.status}).`);
  const target = resolveHolderTarget(db, holderType, holderId);
  if (typeof target === "string") return fail(db, target);
  if (sameHolder(existing, target)) return fail(db, "Asset is already assigned to this holder.");
  const fromHolder = assetHolderLabel(db, existing);
  const date = todayStr();
  return {
    db: {
      ...db,
      assets: upd(db.assets, assetId, {
        holderType: target.holderType, employeeId: target.employeeId, departmentId: target.departmentId,
        holderName: target.holderName, updatedAt: date,
        history: [...existing.history, assetEvent(existing, "Transferred", by, note || `Transferred from ${fromHolder} to ${target.label}`, {
          fromHolder, toHolder: target.label, employeeId: target.employeeId,
        })],
      }),
    },
    message: `${existing.tag}: transferred to ${target.label}.`,
  };
}

export function returnAssetToStore(
  db: Db, assetId: string, by: string,
  options: { condition?: string; note?: string } = {},
): Result {
  const existing = db.assets.find((a) => a.id === assetId);
  if (!existing) return fail(db, "Asset not found.");
  if (existing.status !== "Assigned") return fail(db, `${existing.tag} is not assigned (current: ${existing.status}).`);
  const condition = options.condition?.trim() || undefined;
  return changeAssetStatus(db, {
    assetId, status: "In Store", holderType: "None", employeeId: "", departmentId: "",
    by, condition, action: "Returned to store", note: options.note?.trim() || "Returned to store",
  });
}

/* ---------- editing and deleting assets ---------- */

/** Why a unit cannot be deleted, or null when it can (only mistakes that were never used). */
export function assetDeleteBlocker(a: Asset): string | null {
  if (a.status === "Assigned") return `${a.serial || a.tag} is assigned to someone now. Return it to the store first, or use Dispose.`;
  const used = a.history.some((h) => ["Assigned", "Transferred", "Returned to store"].includes(String(h.action)));
  if (used) return `${a.serial || a.tag} has been assigned before, so its history must be kept. Use Dispose instead.`;
  return null;
}

/** Deletes units registered by mistake (soft delete: hidden everywhere, kept on the server). */
export function deleteAssets(db: Db, ids: string[], by: string, reason: string): Result {
  const why = reason.trim();
  if (!why) return fail(db, "Give a reason for deleting (e.g. registered twice by mistake).");
  if (ids.length === 0) return fail(db, "Nothing selected to delete.");
  for (const id of ids) {
    const a = db.assets.find((x) => x.id === id && !x.removedAt);
    if (!a) return fail(db, "Asset not found.");
    const blocker = assetDeleteBlocker(a);
    if (blocker) return fail(db, blocker);
  }
  const at = nowIso();
  const wanted = new Set(ids);
  return {
    db: {
      ...db,
      assets: db.assets.map((a) => (wanted.has(a.id)
        ? { ...a, removedAt: at, removedBy: by, removedReason: why, updatedAt: todayStr(), history: [...a.history, assetEvent(a, "Deleted", by, why)] }
        : a)),
    },
    message: ids.length === 1 ? "Asset deleted." : `${ids.length} assets deleted.`,
  };
}

/** Units still in the register (deleted mistakes excluded). */
export const liveAssets = (assets: Asset[]) => assets.filter((a) => !a.removedAt);

/**
 * Corrects the name / category of every unit of an item at once, and optionally
 * sets the same value for all of them. Each unit's history records the change.
 */
export function updateAssetItem(
  db: Db, key: string, f: { name: string; category: string; cost?: number | null }, by: string,
): Result {
  const name = f.name.trim().replace(/\s+/g, " ");
  const category = f.category.trim().replace(/\s+/g, " ") || "General";
  if (!name) return fail(db, "Asset name is required.");
  if (name.length > 120) return fail(db, "Asset name must be 120 characters or fewer.");
  const cost = f.cost === undefined || f.cost === null ? null : Number(f.cost);
  if (cost !== null && (!Number.isFinite(cost) || cost < 0)) return fail(db, "Value must be zero or more.");
  const units = db.assets.filter((a) => !a.removedAt && assetItemKey(a) === key);
  if (units.length === 0) return fail(db, "Item not found.");
  const ids = new Set(units.map((a) => a.id));
  const date = todayStr();
  return {
    db: {
      ...db,
      assets: db.assets.map((a) => {
        if (!ids.has(a.id)) return a;
        const changes = [
          a.name !== name && `name ${a.name} → ${name}`,
          a.category !== category && `category ${a.category} → ${category}`,
          cost !== null && a.cost !== cost && `value ${a.cost} → ${cost}`,
        ].filter(Boolean).join(", ");
        if (!changes) return a;
        return { ...a, name, category, ...(cost !== null ? { cost } : {}), updatedAt: date, history: [...a.history, assetEvent(a, "Updated", by, `Item corrected: ${changes}`)] };
      }),
    },
    message: `${units.length} unit${units.length === 1 ? "" : "s"} updated.`,
  };
}

/* ---------- asset items: identical assets grouped by name + category ---------- */

/** Assets with the same name and category are the same item ("Laptop · IT Equipment"). */
export function assetItemKey(a: Pick<Asset, "name" | "category">): string {
  const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
  return `${norm(a.name)}|${norm(a.category || "General")}`;
}

export type AssetItem = {
  key: string; name: string; category: string;
  /** Every unit of the item, sorted by serial number. */
  units: Asset[];
  /** Units still owned (everything except Disposed). */
  total: number; assigned: number; available: number; underRepair: number; lost: number; disposed: number;
  totalValue: number; assignedValue: number; availableValue: number;
};

const bySerial = (a: Asset, b: Asset) => (a.serial || a.tag).localeCompare(b.serial || b.tag, undefined, { numeric: true, sensitivity: "base" });

/** Groups units into items and counts how many are assigned, available, under repair or lost. */
export function assetItems(assets: Asset[]): AssetItem[] {
  const map = new Map<string, Asset[]>();
  for (const a of liveAssets(assets)) {
    const key = assetItemKey(a);
    map.set(key, [...(map.get(key) ?? []), a]);
  }
  return [...map.entries()].map(([key, list]) => {
    const units = [...list].sort(bySerial);
    const owned = units.filter((u) => u.status !== "Disposed");
    const sum = (xs: Asset[]) => xs.reduce((s, u) => s + (Number(u.cost) || 0), 0);
    const assigned = owned.filter((u) => u.status === "Assigned");
    const available = owned.filter((u) => u.status === "In Store");
    return {
      key, name: units[0].name.trim(), category: units[0].category?.trim() || "General", units,
      total: owned.length, assigned: assigned.length, available: available.length,
      underRepair: owned.filter((u) => u.status === "Under Repair").length,
      lost: owned.filter((u) => u.status === "Lost").length,
      disposed: units.length - owned.length,
      totalValue: sum(owned), assignedValue: sum(assigned), availableValue: sum(available),
    };
  }).sort((a, b) => a.name.localeCompare(b.name) || a.category.localeCompare(b.category));
}

/** The in-store units of an item, next one to hand out first (lowest serial). */
export function availableUnits(assets: Asset[], key: string): Asset[] {
  return liveAssets(assets).filter((a) => a.status === "In Store" && assetItemKey(a) === key).sort(bySerial);
}

/** A lost asset that turns up again goes back to the store, and the find is recorded. */
export function markAssetFound(
  db: Db, assetId: string, by: string,
  options: { condition?: string; note?: string } = {},
): Result {
  const existing = db.assets.find((a) => a.id === assetId);
  if (!existing) return fail(db, "Asset not found.");
  if (existing.status !== "Lost") return fail(db, `${existing.tag} is not marked lost (current: ${existing.status}).`);
  const r = changeAssetStatus(db, {
    assetId, status: "In Store", holderType: "None", employeeId: "", departmentId: "",
    by, condition: options.condition, action: "Found", note: options.note?.trim() || "Found and returned to store",
  });
  if (r.error) return r;
  // Being physically located also clears any open verification discrepancy.
  return { db: { ...r.db, assets: upd(r.db.assets, assetId, { discrepancy: false }) }, message: `${existing.tag}: found and back in store.` };
}

export const MAX_ASSETS_PER_REGISTRATION = 200;

/**
 * Registers one or more identical assets in one step. Each gets its own asset
 * ID (tag) and the asset code typed for it; codes must be unique.
 */
export function createAssets(
  db: Db, user: AppUser,
  f: AssetForm & { quantity: number; codes: string[] },
): Result {
  const quantity = Math.floor(Number(f.quantity));
  if (!Number.isFinite(quantity) || quantity < 1 || quantity > MAX_ASSETS_PER_REGISTRATION) {
    return fail(db, `Quantity must be between 1 and ${MAX_ASSETS_PER_REGISTRATION}.`);
  }
  const name = f.name.trim();
  if (!name) return fail(db, "Asset name is required.");
  const codes = (f.codes ?? []).map((s) => s.trim());
  if (codes.length !== quantity || codes.some((c) => !c)) {
    return fail(db, `Enter an asset code for every item (${quantity} needed).`);
  }
  const seen = new Set<string>();
  for (const c of codes) {
    if (seen.has(c.toLowerCase())) return fail(db, `Asset code ${c} is entered twice.`);
    seen.add(c.toLowerCase());
  }
  let next = db;
  const tags: string[] = [];
  for (const serial of codes) {
    const r = createAsset(next, user, { ...f, serial });
    if (r.error) return fail(db, r.error);
    next = r.db;
    tags.push(next.assets[0].tag);
  }
  const message = quantity === 1
    ? `${tags[0]} registered (asset code ${codes[0]}).`
    : `${quantity} assets registered: ${tags[0]} – ${tags[tags.length - 1]} (asset codes ${codes[0]} – ${codes[codes.length - 1]}).`;
  return { db: next, message };
}

export function changeAssetCondition(
  db: Db, assetId: string, condition: string, by: string, note = "",
): Result {
  const existing = db.assets.find((a) => a.id === assetId);
  if (!existing) return fail(db, "Asset not found.");
  const next = condition.trim();
  if (!next) return fail(db, "Condition is required.");
  if (existing.condition === next) return fail(db, `Condition is already ${next}.`);
  return {
    db: {
      ...db,
      assets: upd(db.assets, assetId, {
        condition: next, updatedAt: todayStr(),
        history: [...existing.history, assetEvent(existing, "Condition Changed", by,
          note ? `${note} (${existing.condition} → ${next})` : `${existing.condition} → ${next}`, {
            condition: next,
          })],
      }),
    },
    message: `${existing.tag}: condition changed to ${next}.`,
  };
}

export type AssetVerificationInput = {
  found: boolean; by: string; note?: string; condition?: string; at?: string;
};

/** Lightweight physical check. A "not found" result raises the discrepancy flag. */
export function verifyAsset(db: Db, assetId: string, f: AssetVerificationInput): Result {
  const existing = db.assets.find((a) => a.id === assetId);
  if (!existing) return fail(db, "Asset not found.");
  if (!f.by.trim()) return fail(db, "Verification must be attributed to a user.");
  const at = f.at?.trim() || todayStr();
  const condition = f.condition?.trim() || undefined;
  const result = f.found ? "Matched" : "Discrepancy";
  return {
    db: {
      ...db,
      assets: upd(db.assets, assetId, {
        verification: { at, by: f.by.trim(), result, note: f.note?.trim() || "", ...(condition ? { condition } : {}) },
        discrepancy: !f.found,
        condition: condition || existing.condition,
        updatedAt: todayStr(),
        history: [...existing.history, assetEvent(existing, f.found ? "Verified" : "Verification discrepancy", f.by.trim(),
          f.note?.trim() || (f.found ? "Asset located and verified" : "Asset could not be located"), {
            condition, discrepancy: !f.found,
          })],
      }),
    },
    message: `${existing.tag}: ${f.found ? "verified" : "flagged for discrepancy"}.`,
  };
}

/* ---------------- asset reports (small, read-only summaries) -------------- */

export type AssetReportRow = Record<string, string | number>;
export type AssetReport = { title: string; columns: string[]; rows: AssetReportRow[] };

export const ASSET_REPORTS = [
  { id: "register", label: "Register", hint: "Every tagged asset with its current status, condition and holder." },
  { id: "holders", label: "Holders", hint: "Assets grouped by the employee, department or store currently holding them." },
  { id: "status", label: "Status & Condition", hint: "Operational mix across status and physical condition." },
  { id: "verification", label: "Verification", hint: "Last physical check and outstanding discrepancies." },
  { id: "value", label: "Value", hint: "Active asset value by office and category." },
] as const;

export type AssetReportId = (typeof ASSET_REPORTS)[number]["id"];

function groupAssets<T>(assets: Asset[], keyOf: (a: Asset) => string, make: (key: string) => T): Map<string, T> {
  const groups = new Map<string, T>();
  for (const a of assets) {
    const key = keyOf(a);
    if (!groups.has(key)) groups.set(key, make(key));
  }
  return groups;
}

export function assetRegisterReport(db: Db): AssetReport {
  return {
    title: "Register",
    columns: ["Asset Code", "Asset ID", "Name", "Category", "Status", "Condition", "Holder", "Office", "Cost"],
    rows: db.assets.map((a) => ({
      "Asset Code": a.serial, "Asset ID": a.tag, Name: a.name, Category: a.category, Status: a.status, Condition: a.condition,
      Holder: assetHolderLabel(db, a), Office: db.companies.find((c) => c.id === a.companyId)?.name ?? "",
      Cost: a.cost,
    })),
  };
}

export function assetHolderReport(db: Db): AssetReport {
  const groups = groupAssets(db.assets, (a) => assetHolderLabel(db, a), (holder) => ({
    Holder: holder, Assets: 0, "Active Value": 0,
  }));
  for (const a of db.assets) {
    const row = groups.get(assetHolderLabel(db, a))!;
    row.Assets += 1;
    if (a.status !== "Disposed" && a.status !== "Lost") row["Active Value"] += a.cost;
  }
  return { title: "Holders", columns: ["Holder", "Assets", "Active Value"], rows: [...groups.values()] };
}

export function assetStatusConditionReport(db: Db): AssetReport {
  const groups = groupAssets(db.assets, (a) => `${a.status}|${a.condition}`, (key) => {
    const [Status, Condition] = key.split("|");
    return { Status, Condition, Assets: 0, Value: 0 };
  });
  for (const a of db.assets) {
    const row = groups.get(`${a.status}|${a.condition}`)!;
    row.Assets += 1;
    if (a.status !== "Disposed" && a.status !== "Lost") row.Value += a.cost;
  }
  return {
    title: "Status & Condition", columns: ["Status", "Condition", "Assets", "Value"],
    rows: [...groups.values()],
  };
}

export function assetVerificationReport(db: Db): AssetReport {
  return {
    title: "Verification",
    columns: ["Asset Code", "Asset ID", "Name", "Last Checked", "Result", "Discrepancy", "Note"],
    rows: db.assets.map((a) => ({
      "Asset Code": a.serial, "Asset ID": a.tag, Name: a.name,
      "Last Checked": a.verification?.at ?? "Not verified",
      Result: a.verification?.result ?? "Not verified",
      Discrepancy: a.discrepancy === true ? "Yes" : "No",
      Note: a.verification?.note ?? "",
    })).sort((a, b) => String(b.Discrepancy).localeCompare(String(a.Discrepancy))),
  };
}

export function assetValueReport(db: Db): AssetReport {
  type ValueRow = { Group: string; Type: string; Assets: number; "Active Value": number };
  const groups = new Map<string, ValueRow>();
  const add = (key: string, type: string): ValueRow => {
    if (!groups.has(key)) groups.set(key, { Group: key, Type: type, Assets: 0, "Active Value": 0 });
    return groups.get(key)!;
  };
  for (const a of db.assets) {
    if (a.status === "Disposed" || a.status === "Lost") continue;
    const office = db.companies.find((c) => c.id === a.companyId)?.name ?? "Unassigned office";
    const officeRow = add(`Office: ${office}`, "Office");
    officeRow.Assets += 1;
    officeRow["Active Value"] += a.cost;
    const categoryRow = add(`Category: ${a.category}`, "Category");
    categoryRow.Assets += 1;
    categoryRow["Active Value"] += a.cost;
  }
  return { title: "Value", columns: ["Group", "Type", "Assets", "Active Value"], rows: [...groups.values()] };
}

export function assetReport(db: Db, id: AssetReportId | string): AssetReport {
  switch (id) {
    case "holders": return assetHolderReport(db);
    case "status": return assetStatusConditionReport(db);
    case "verification": return assetVerificationReport(db);
    case "value": return assetValueReport(db);
    default: return assetRegisterReport(db);
  }
}

/* =========================================================
   VENDOR CRUD (pure operations with server-side validation)
   ========================================================= */

type VendorForm = {
  name: string; contact: string; phone: string; email: string; address: string; notes: string; status: ActiveState;
};

function normalizeVendorForm(f: VendorForm): VendorForm {
  return {
    name: f.name.trim(),
    contact: f.contact.trim(),
    phone: f.phone.trim(),
    email: f.email.trim(),
    address: f.address.trim(),
    notes: f.notes.trim(),
    status: f.status,
  };
}

/* ---------- employee identity (ID, phone, email must be unique) ---------- */

export type EmployeeIdentityField = "empId" | "phone" | "email";

/**
 * Comparable form of a phone number: digits only, without the Bangladesh
 * country code or leading zeros, so "+880 1711-000000" equals "01711000000".
 */
export function normalizePhone(phone: string): string {
  return phone.replace(/\D/g, "").replace(/^880/, "").replace(/^0+/, "");
}

/**
 * Field-by-field problems with an employee's ID, phone and email: missing or
 * badly formatted values, and values already used by another employee
 * (including former employees, so records stay unambiguous).
 */
export function employeeIdentityErrors(
  employees: Employee[],
  f: { empId: string; phone: string; email: string },
  editingId: string | null,
): Partial<Record<EmployeeIdentityField, string>> {
  const errors: Partial<Record<EmployeeIdentityField, string>> = {};
  const others = employees.filter((x) => x.id !== editingId);
  const who = (x: Employee) => `${x.name} (${x.empId}${x.status === "Active" ? "" : `, ${x.status.toLowerCase()}`})`;

  const empId = f.empId.trim();
  if (!empId) errors.empId = "Employee ID is required.";
  else {
    const taken = others.find((x) => x.empId.trim().toLowerCase() === empId.toLowerCase());
    if (taken) errors.empId = `Employee ID ${empId.toUpperCase()} is already used by ${who(taken)}.`;
  }

  const phone = f.phone.trim();
  if (phone) {
    const digits = phone.replace(/\D/g, "");
    if (!/^[\d\s+()-]+$/.test(phone) || digits.length < 7 || digits.length > 15) {
      errors.phone = "Enter a valid phone number (7–15 digits).";
    } else {
      const key = normalizePhone(phone);
      const taken = others.find((x) => x.phone && normalizePhone(x.phone) === key);
      if (taken) errors.phone = `This phone number is already used by ${who(taken)}.`;
    }
  }

  const email = f.email.trim().toLowerCase();
  if (email) {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
      errors.email = "Enter a valid email address (e.g. name@company.com).";
    } else {
      const taken = others.find((x) => x.email && x.email.trim().toLowerCase() === email);
      if (taken) errors.email = `This email is already used by ${who(taken)}.`;
    }
  }
  return errors;
}

/* ---------- clients (gift recipients) ---------- */

function cleanClient(f: ClientForm) {
  const t = (v: string) => String(v ?? "").trim().replace(/\s+/g, " ");
  return { name: t(f.name), organization: t(f.organization), phone: t(f.phone), email: t(f.email), address: t(f.address), notes: t(f.notes) };
}

/** Same person at the same organization counts as one client. */
function sameClient(c: Client, name: string, organization: string) {
  return c.name.toLowerCase() === name.toLowerCase() && c.organization.toLowerCase() === organization.toLowerCase();
}

export function createClient(db: Db, f: ClientForm, user: AppUser): Result & { clientId?: string } {
  const data = cleanClient(f);
  if (!data.name) return fail(db, "Client name is required.");
  if (data.name.length > 80 || data.organization.length > 80) return fail(db, "Client name and organization must be 80 characters or fewer.");
  const clients = db.clients ?? [];
  const existing = clients.find((c) => sameClient(c, data.name, data.organization));
  if (existing) return { ...fail(db, "This client is already on the list."), clientId: existing.id };
  const id = makeId("cl");
  const client: Client = { id, ...data, status: "Active", createdAt: nowIso(), createdBy: user.name };
  return { db: { ...db, clients: [...clients, client] }, message: "Client added.", clientId: id };
}

export function updateClient(db: Db, id: string, f: ClientForm): Result {
  const data = cleanClient(f);
  if (!data.name) return fail(db, "Client name is required.");
  const clients = db.clients ?? [];
  if (clients.some((c) => c.id !== id && sameClient(c, data.name, data.organization))) return fail(db, "Another client already has this name and organization.");
  return { db: { ...db, clients: upd(clients, id, { ...data, ...(f.status ? { status: f.status } : {}) }) }, message: "Client updated." };
}

export function toggleClientStatus(db: Db, id: string): Result {
  const c = (db.clients ?? []).find((x) => x.id === id);
  if (!c) return fail(db, "Client not found.");
  const status: ActiveState = c.status === "Active" ? "Inactive" : "Active";
  return { db: { ...db, clients: upd(db.clients ?? [], id, { status }) }, message: `Client ${status === "Active" ? "reactivated" : "deactivated"}.` };
}

/** Everything given to one client (rejected/reversed distributions excluded). */
export function clientGifts(db: Db, clientId: string) {
  const gifts = db.issues.filter((i) => i.clientId === clientId && i.status !== "Rejected" && i.status !== "Reversed");
  let items = 0;
  let value = 0;
  for (const i of gifts) for (const l of i.lines) { items += l.qty; value += l.qty * l.unitCost; }
  const last = gifts.reduce((m, i) => (i.date > m ? i.date : m), "");
  return { gifts, items, value, last };
}

export function createVendor(db: Db, f: VendorForm): Result {
  const data = normalizeVendorForm(f);
  if (!data.name) return fail(db, "Vendor name is required.");
  if (db.vendors.some((v) => v.name.toLowerCase() === data.name.toLowerCase())) {
    return fail(db, "This vendor already exists.");
  }
  return {
    db: {
      ...db,
      vendors: [...db.vendors, { id: makeId("v"), ...data }],
    },
    message: "Vendor added.",
  };
}

export function updateVendor(db: Db, id: string, f: VendorForm): Result {
  const existing = db.vendors.find((v) => v.id === id);
  if (!existing) return fail(db, "Vendor not found.");
  const data = normalizeVendorForm(f);
  if (!data.name) return fail(db, "Vendor name is required.");
  if (db.vendors.some((v) => v.id !== id && v.name.toLowerCase() === data.name.toLowerCase())) {
    return fail(db, "This vendor already exists.");
  }
  return {
    db: {
      ...db,
      vendors: upd(db.vendors, id, data),
    },
    message: "Vendor updated.",
  };
}

export function toggleVendorStatus(db: Db, id: string): Result {
  const existing = db.vendors.find((v) => v.id === id);
  if (!existing) return fail(db, "Vendor not found.");
  return {
    db: { ...db, vendors: upd(db.vendors, id, { status: existing.status === "Active" ? "Inactive" : "Active" }) },
    message: `Vendor ${existing.name} ${existing.status === "Active" ? "deactivated" : "activated"}. History and transactions are preserved.`,
  };
}

function openLines(db: Db, employeeId: string, productId: string) {
  return employeePossession(db, employeeId)
    .filter((r) => r.line.productId === productId)
    .sort((a, b) => a.issue.date.localeCompare(b.issue.date));
}

export function recordEmployeeReturn(
  db: Db, user: AppUser,
  f: { employeeId: string; date: string; reason: string; receivedBy: string; notes: string; lines: { productId: string; qty: number; condition: string }[] }
): Result {
  const emp = db.employees.find((e) => e.id === f.employeeId);
  if (!emp) return fail(db, "Select an employee.");
  if (!f.receivedBy.trim()) return fail(db, "Enter who received the return.");
  if (!f.lines.length || f.lines.some((l) => !l.productId || !(l.qty > 0))) return fail(db, "Add at least one product with a quantity above zero.");
  const { db: d1, no } = withNo(db, "RET");
  let issues = d1.issues;
  const ledger: LedgerEntry[] = [];
  const damages: Damage[] = [];
  const lines: ReturnLine[] = [];
  for (const l of f.lines) {
    const p = db.products.find((x) => x.id === l.productId);
    if (!p) return fail(db, "Unknown product.");
    let remaining = l.qty;
    const alloc: Alloc[] = [];
    for (const o of openLines({ ...d1, issues }, emp.id, l.productId)) {
      if (remaining <= EPS) break;
      const take = Math.min(o.open, remaining);
      remaining = round3(remaining - take);
      alloc.push({ issueId: o.issue.id, idx: o.idx, qty: take });
      issues = issues.map((i) =>
        i.id !== o.issue.id ? i : {
          ...i,
          lines: i.lines.map((ln, k) =>
            k !== o.idx ? ln : l.condition === "Lost" ? { ...ln, lostQty: round3(ln.lostQty + take) } : { ...ln, returnedQty: round3(ln.returnedQty + take) }
          ),
        }
      );
    }
    if (remaining > EPS) return fail(db, `${p.name}: this employee holds only ${round3(l.qty - remaining)} ${p.baseUnit}.`);
    if (l.condition === "Good") ledger.push(led(p.id, "Employee Return", l.qty, no, emp.name, f.receivedBy.trim(), f.reason, f.date || todayStr()));
    if (l.condition === "Lost") {
      damages.push({ id: makeId("dm"), date: f.date || todayStr(), productId: p.id, qty: l.qty, kind: "Loss", source: "Employee Loss", employeeId: emp.id, reference: no, reason: f.reason, by: f.receivedBy.trim(), value: l.qty * p.unitCost });
    }
    lines.push({ productId: p.id, qty: l.qty, condition: l.condition, alloc });
  }
  const doc: ReturnDoc = {
    id: makeId("rt"), no, date: f.date || todayStr(), source: "Employee", employeeId: emp.id, vendorId: "", receiptId: "", lines,
    reason: f.reason.trim(), receivedBy: f.receivedBy.trim(), notes: f.notes.trim(),
    status: lines.some((l) => l.condition === "Damaged") ? "Pending Inspection" : "Completed", creditAmount: 0, inspection: "", createdBy: user.name,
  };
  return {
    db: { ...d1, issues, returns: [doc, ...d1.returns], ledger: [...d1.ledger, ...ledger], damages: [...d1.damages, ...damages] },
    message: doc.status === "Pending Inspection" ? `${no} recorded. Damaged items are waiting for inspection.` : `${no} recorded.`,
  };
}

/** Writes off every outstanding issue line and assigned asset when an employee leaves. */
export function clearEmployeeLiability(
  db: Db, f: { employeeId: string; reason: string; by: string; at?: string }
): Db {
  const date = f.at || todayStr();
  const reason = f.reason.trim();
  const open = employeePossession(db, f.employeeId);
  const openByIssue = new Map<string, Map<number, number>>();
  for (const row of open) {
    const lines = openByIssue.get(row.issue.id) ?? new Map<number, number>();
    lines.set(row.idx, row.open);
    openByIssue.set(row.issue.id, lines);
  }
  const issues = db.issues.map((issue) => {
    const lines = openByIssue.get(issue.id);
    if (!lines) return issue;
    return {
      ...issue,
      lines: issue.lines.map((line, idx) =>
        lines.has(idx) ? { ...line, lostQty: round3(line.lostQty + (lines.get(idx) ?? 0)) } : line
      ),
    };
  });
  const damages: Damage[] = open.map((row) => ({
    id: makeId("dm"),
    date,
    productId: row.line.productId,
    qty: row.open,
    kind: "Loss",
    source: "Employee Loss",
    employeeId: f.employeeId,
    reference: row.issue.no,
    reason,
    by: f.by,
    value: round3(row.open * (row.product?.unitCost ?? row.line.unitCost)),
  }));
  const assets = db.assets.map((a) =>
    a.employeeId === f.employeeId && a.status === "Assigned"
      ? {
          ...a,
          status: "Lost" as const,
          holderType: "None" as const,
          employeeId: "",
          departmentId: "",
          updatedAt: date,
          history: [...a.history, { date, action: "Marked lost at clearance", by: f.by, note: reason, employeeId: f.employeeId }],
        }
      : a
  );
  // No ledger entry: the stock left the store when the issue was finalized.
  return { ...db, issues, damages: [...db.damages, ...damages], assets };
}

export function inspectReturn(db: Db, id: string, decision: "Write off" | "Restock" | "Reject", by: string): Result {
  const r = db.returns.find((x) => x.id === id);
  if (!r || r.status !== "Pending Inspection") return fail(db, "Nothing to inspect.");
  const emp = db.employees.find((e) => e.id === r.employeeId);
  let issues = db.issues;
  const ledger: LedgerEntry[] = [];
  const damages: Damage[] = [];
  for (const l of r.lines.filter((x) => x.condition === "Damaged")) {
    const p = db.products.find((x) => x.id === l.productId);
    if (decision === "Restock") ledger.push(led(l.productId, "Employee Return", l.qty, r.no, emp?.name ?? "Employee", by, "Inspection: usable, restocked"));
    if (decision === "Write off") {
      damages.push({ id: makeId("dm"), date: todayStr(), productId: l.productId, qty: l.qty, kind: "Damage", source: "Employee Return", employeeId: r.employeeId, reference: r.no, reason: "Damaged on return", by, value: l.qty * (p?.unitCost ?? 0) });
    }
    if (decision === "Reject") {
      for (const a of l.alloc) {
        issues = issues.map((i) =>
          i.id !== a.issueId ? i : { ...i, lines: i.lines.map((ln, k) => (k !== a.idx ? ln : { ...ln, returnedQty: round3(ln.returnedQty - a.qty) })) }
        );
      }
    }
  }
  // A rejected inspection puts the returned quantity back on the issue line,
  // so the return document must not stay "Completed" as if stock was handled.
  const status: ReturnStatus = decision === "Reject" ? "Rejected" : "Completed";
  return {
    db: { ...db, issues, returns: upd(db.returns, id, { status, inspection: `${decision} by ${by}` }), ledger: [...db.ledger, ...ledger], damages: [...db.damages, ...damages] },
    message: `Inspection saved: ${decision}.`,
  };
}

export function createVendorReturn(
  db: Db, user: AppUser,
  f: { vendorId: string; receiptId: string; date: string; reason: string; receivedBy: string; notes: string; lines: { productId: string; qty: number; condition: string }[] }
): Result {
  const receipt = db.receipts.find((r) => r.id === f.receiptId && r.status === "Received" && r.vendorId === f.vendorId);
  if (!receipt) return fail(db, "Select a received receipt of this vendor.");
  if (!f.reason.trim()) return fail(db, "A reason is required.");
  if (!f.receivedBy.trim()) return fail(db, "Enter who is handling this return.");
  if (!f.lines.length || f.lines.some((l) => !l.productId || !(l.qty > 0))) return fail(db, "Add at least one product with a quantity above zero.");
  // Track allocations within this request too: two lines of the same product
  // must sum to the receipt quantity, not each see the full receipt quantity.
  const allocated = new Map<string, number>();
  for (const l of f.lines) {
    const rl = receipt.lines.find((x) => x.productId === l.productId);
    if (!rl) return fail(db, "A product does not belong to the selected receipt.");
    const already = db.returns
      .filter((x) => x.source === "Vendor" && x.receiptId === receipt.id && x.status !== "Rejected")
      .reduce((s, x) => s + x.lines.filter((y) => y.productId === l.productId).reduce((a, y) => a + y.qty, 0), 0)
      + (allocated.get(l.productId) ?? 0);
    if (l.qty > rl.qty - already + EPS) return fail(db, `Only ${round3(rl.qty - already)} of ${pname(db, l.productId)} can still be returned for this receipt.`);
    allocated.set(l.productId, (allocated.get(l.productId) ?? 0) + l.qty);
  }
  const { db: d1, no } = withNo(db, "VRT");
  const doc: ReturnDoc = {
    id: makeId("rt"), no, date: f.date || todayStr(), source: "Vendor", employeeId: "", vendorId: f.vendorId, receiptId: receipt.id,
    lines: f.lines.map((l) => ({ ...l, alloc: [] })), reason: f.reason.trim(), receivedBy: f.receivedBy.trim(), notes: f.notes.trim(),
    status: "Pending Approval", creditAmount: 0, inspection: "", createdBy: user.name,
  };
  return routeApproval({ ...d1, returns: [doc, ...d1.returns] }, user, "vendorReturn", doc.id, `Vendor return ${no}`, `${doc.lines.length} line(s) against ${receipt.no}`);
}

export function markVendorCredit(db: Db, id: string, amount: number): Result {
  const r = db.returns.find((x) => x.id === id);
  if (!r || r.status !== "Returned to Vendor") return fail(db, "Only returned items can be marked as credited.");
  if (amount < 0) return fail(db, "Credit amount cannot be negative.");
  return { db: { ...db, returns: upd(db.returns, id, { status: "Credited", creditAmount: amount }) }, message: "Vendor credit recorded." };
}

/* =========================================================
   REPORT CALCULATIONS (pure: Db in, data out)
   ========================================================= */

export type MonthMovementRow = {
  p: Product;
  opening: number;
  received: number;
  issued: number;
  empReturn: number;
  vendorReturn: number;
  adjustment: number;
  damage: number;
  closing: number;
  receivedValue: number;
  issuedValue: number;
  lossValue: number;
};

export function monthlyMovement(db: Db, month: string): MonthMovementRow[] {
  return db.products.map((p) => {
    const entries = db.ledger.filter((e) => e.productId === p.id);
    const opening = round3(entries.filter((e) => e.date.slice(0, 7) < month).reduce((s, e) => s + e.qty, 0));
    const inM = entries.filter((e) => e.date.slice(0, 7) === month);
    const sum = (types: LedgerType[]) => round3(inM.filter((e) => types.includes(e.type)).reduce((s, e) => s + e.qty, 0));
    const received = sum(["Receive", "Opening"]);
    const issued = -sum(["Issue", "Reversal"]);
    const empReturn = sum(["Employee Return"]);
    const vendorRet = -sum(["Vendor Return"]);
    const adj = sum(["Adjustment"]);
    const dmg = -sum(["Damage", "Loss"]);
    const closing = round3(opening + received - issued + empReturn - vendorRet + adj - dmg);
    const issuedValue = db.issues
      .filter((i) => (i.status === "Awaiting Acknowledgement" || i.status === "Completed") && i.date.slice(0, 7) === month)
      .reduce((s, i) => s + i.lines.filter((l) => l.productId === p.id).reduce((a, l) => a + l.qty * l.unitCost, 0), 0);
    const receivedValue = db.receipts
      .filter((r) => r.status === "Received" && r.date.slice(0, 7) === month)
      .reduce((s, r) => s + r.lines.filter((l) => l.productId === p.id).reduce((a, l) => a + l.qty * l.unitPrice, 0), 0);
    const lossValue = db.damages.filter((x) => x.productId === p.id && x.date.slice(0, 7) === month).reduce((s, x) => s + x.value, 0);
    return { p, opening, received, issued, empReturn, vendorReturn: vendorRet, adjustment: adj, damage: dmg, closing, issuedValue, receivedValue, lossValue };
  });
}

/** Same columns as monthlyMovement, but for an arbitrary inclusive date range. */
export function movementInRange(db: Db, from?: string, to?: string): MonthMovementRow[] {
  const inRange = (date: string) => (!from || date >= from) && (!to || date <= to);
  const beforeRange = (date: string) => Boolean(from && date < from);
  return db.products.map((p) => {
    const entries = db.ledger.filter((e) => e.productId === p.id);
    const opening = round3(entries.filter((e) => beforeRange(e.date)).reduce((s, e) => s + e.qty, 0));
    const inR = entries.filter((e) => inRange(e.date));
    const sum = (types: LedgerType[]) => round3(inR.filter((e) => types.includes(e.type)).reduce((s, e) => s + e.qty, 0));
    const received = sum(["Receive", "Opening"]);
    const issued = -sum(["Issue", "Reversal"]);
    const empReturn = sum(["Employee Return"]);
    const vendorRet = -sum(["Vendor Return"]);
    const adj = sum(["Adjustment"]);
    const dmg = -sum(["Damage", "Loss"]);
    const closing = round3(opening + received - issued + empReturn - vendorRet + adj - dmg);
    const issuedValue = db.issues
      .filter((i) => (i.status === "Awaiting Acknowledgement" || i.status === "Completed") && inRange(i.date))
      .reduce((s, i) => s + i.lines.filter((l) => l.productId === p.id).reduce((a, l) => a + l.qty * l.unitCost, 0), 0);
    const receivedValue = db.receipts
      .filter((r) => r.status === "Received" && inRange(r.date))
      .reduce((s, r) => s + r.lines.filter((l) => l.productId === p.id).reduce((a, l) => a + l.qty * l.unitPrice, 0), 0);
    const lossValue = db.damages.filter((x) => x.productId === p.id && inRange(x.date)).reduce((s, x) => s + x.value, 0);
    return { p, opening, received, issued, empReturn, vendorReturn: vendorRet, adjustment: adj, damage: dmg, closing, issuedValue, receivedValue, lossValue };
  });
}

export type DateRangeFilter = { from?: string; to?: string };

export function ledgerInRange(db: Db, from?: string, to?: string): LedgerEntry[] {
  return db.ledger.filter((e) => {
    const d = e.date;
    return (!from || d >= from) && (!to || d <= to);
  });
}

export function issuesInRange(db: Db, from?: string, to?: string): Issue[] {
  return db.issues.filter((i) => (!from || i.date >= from) && (!to || i.date <= to));
}

export function receiptsInRange(db: Db, from?: string, to?: string): Receipt[] {
  return db.receipts.filter((r) => (!from || r.date >= from) && (!to || r.date <= to));
}

export function damagesInRange(db: Db, from?: string, to?: string): Damage[] {
  return db.damages.filter((x) => (!from || x.date >= from) && (!to || x.date <= to));
}

export function returnsInRange(db: Db, from?: string, to?: string): ReturnDoc[] {
  return db.returns.filter((r) => (!from || r.date >= from) && (!to || r.date <= to));
}

export type EmployeeMovement = {
  employee: AppUser | Employee;
  issuedQty: number;
  issuedValue: number;
  returnedQty: number;
  returnedValue: number;
  lostQty: number;
  lostValue: number;
  outstandingQty: number;
};

export function employeeMovement(db: Db, employeeId: string, filter?: DateRangeFilter): EmployeeMovement {
  const emp = db.employees.find((e) => e.id === employeeId) ?? db.users.find((u) => u.id === employeeId);
  const issues = issuesInRange(db, filter?.from, filter?.to).filter((i) => i.employeeId === employeeId);
  let issuedQty = 0;
  let issuedValue = 0;
  let returnedQty = 0;
  let returnedValue = 0;
  let lostQty = 0;
  let lostValue = 0;
  let outstandingQty = 0;
  issues.forEach((i) => {
    i.lines.forEach((l) => {
      const qty = Math.max(0, num(l.qty));
      const returned = Math.max(0, num(l.returnedQty));
      const lost = Math.max(0, num(l.lostQty));
      issuedQty += qty;
      issuedValue += qty * l.unitCost;
      returnedQty += returned;
      returnedValue += returned * l.unitCost;
      lostQty += lost;
      lostValue += lost * l.unitCost;
      // Only live issues contribute to what the employee still holds. Reversed
      // and rejected issues were already put back into stock by their own
      // ledger entries.
      if (i.status === "Awaiting Acknowledgement" || i.status === "Completed") {
        outstandingQty += Math.max(0, round3(qty - returned - lost));
      }
    });
  });
  return {
    employee: emp ?? { id: employeeId, name: "Unknown", role: "Receptionist", employeeId: "", active: true, backupAccess: false, createdBy: "", createdAt: "" },
    issuedQty: round3(issuedQty), issuedValue: round3(issuedValue),
    returnedQty: round3(returnedQty), returnedValue: round3(returnedValue),
    lostQty: round3(lostQty), lostValue: round3(lostValue),
    outstandingQty: round3(outstandingQty),
  };
}

export type VendorMovement = {
  vendor: Vendor;
  receipts: number;
  purchased: number;
  returnedQty: number;
  returnedValue: number;
  netPayable: number;
};

export function vendorMovement(db: Db, vendorId: string, filter?: DateRangeFilter): VendorMovement {
  const vendor = db.vendors.find((v) => v.id === vendorId);
  const recs = receiptsInRange(db, filter?.from, filter?.to).filter((r) => r.vendorId === vendorId && r.status === "Received");
  let purchased = 0;
  recs.forEach((r) => {
    r.lines.forEach((l) => { purchased += l.qty * l.unitPrice; });
  });
  const rets = returnsInRange(db, filter?.from, filter?.to).filter((r) => r.source === "Vendor" && r.vendorId === vendorId && (r.status === "Returned to Vendor" || r.status === "Credited"));
  let returnedQty = 0;
  let returnedValue = 0;
  let credited = 0;
  rets.forEach((r) => {
    const receipt = db.receipts.find((x) => x.id === r.receiptId);
    credited += r.creditAmount;
    r.lines.forEach((l) => {
      returnedQty += l.qty;
      // Price each line directly. Dividing the document total by total qty
      // under-values returns with fractional quantities and mixes prices when
      // lines have different unit costs.
      returnedValue += l.qty * (receipt?.lines.find((x) => x.productId === l.productId)?.unitPrice ?? 0);
    });
  });
  return { vendor: vendor ?? { id: vendorId, name: "Unknown", contact: "", phone: "", email: "", address: "", notes: "", status: "Active" }, receipts: recs.length, purchased: round3(purchased), returnedQty: round3(returnedQty), returnedValue: round3(returnedValue), netPayable: round3(Math.max(0, purchased - returnedValue - credited)) };
}

export type DamageSummary = {
  date: string;
  product: Product;
  kind: "Damage" | "Loss";
  qty: number;
  source: string;
  employee: string;
  reference: string;
  reason: string;
  value: number;
};

export function damageSummary(db: Db, filter?: DateRangeFilter): DamageSummary[] {
  return damagesInRange(db, filter?.from, filter?.to).map((x) => ({
    date: x.date,
    product: db.products.find((p) => p.id === x.productId) ?? { id: x.productId, code: "", name: "Unknown", category: "", itemType: "Consumable", intendedFor: "General", baseUnit: "", packUnit: "", packSize: 0, unitWeightKg: 0, minStock: 0, unitCost: 0, vendorId: "", location: "", image: "", status: "Active", createdAt: "", updatedAt: "" },
    kind: x.kind,
    qty: x.qty,
    source: x.source,
    employee: db.employees.find((e) => e.id === x.employeeId)?.name ?? "—",
    reference: x.reference,
    reason: x.reason,
    value: x.value,
  }));
}

export function stockValuation(db: Db): { product: Product; qty: number; unitCost: number; value: number }[] {
  const stock = stockMap(db.ledger);
  return db.products
    .filter((p) => p.status === "Active")
    .map((p) => ({ product: p, qty: stock[p.id] ?? 0, unitCost: p.unitCost, value: round3((stock[p.id] ?? 0) * p.unitCost) }))
    .filter((x) => x.qty > 0);
}
