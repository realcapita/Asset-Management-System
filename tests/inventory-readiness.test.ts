import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  seedDb, normalizeDb, stockMap, round3, led, createReceipt, createIssue,
  recordEmployeeReturn, reverseIssue, inspectReturn, createVendorReturn,
  markVendorCredit, vendorStats, employeeMovement, decideApproval,
  employeePossession,
  type AppUser,
  type Db,
} from "../lib/inventory-ops.ts";
import { validateState } from "../lib/validate-state.ts";

/* Focused readiness checks for inventory business integrity and UI contracts.
 * All fixtures are in memory; no project data or database is touched. */

const SA: AppUser = {
  id: "sa", name: "Owner", role: "Super Admin", employeeId: "", active: true,
  backupAccess: true, createdBy: "System", createdAt: "2026-01-01",
  username: "owner", email: "owner@example.com",
};
const MGR: AppUser = {
  id: "mgr", name: "Manager", role: "Manager", employeeId: "", active: true,
  backupAccess: false, createdBy: "Owner", createdAt: "2026-01-01",
};

const fresh = (): Db => normalizeDb(seedDb())!;
const compSrc = readFileSync(fileURLToPath(new URL("../app/components/InventoryManagement.tsx", import.meta.url)), "utf8");

function around(src: string, needle: string, before = 0, after = 700): string {
  const i = src.indexOf(needle);
  assert.notEqual(i, -1, `source must contain ${needle}`);
  return src.slice(Math.max(0, i - before), i + needle.length + after);
}

/* =========================================================
   1. Account identity typing / normalization
   ========================================================= */

test("normalizeDb preserves optional company-login identity fields", () => {
  const db = fresh();
  db.users[0] = { ...db.users[0], username: "owner.login", email: "owner@example.com" };
  const normalized = normalizeDb(JSON.stringify(db));
  assert.ok(normalized);
  assert.equal(normalized!.users[0].username, "owner.login");
  assert.equal(normalized!.users[0].email, "owner@example.com");
});

/* =========================================================
   2. Vendor payable / credit
   ========================================================= */

test("vendorStats returns deterministic netPayable without double-counting credit", () => {
  const db = fresh();
  const received = createReceipt(db, SA, {
    vendorId: "v-1", date: "2026-01-02", invoiceNo: "INV-NP", challanNo: "CH-NP",
    challanImage: "", receivedBy: "Store", destination: "Main Store", notes: "",
    lines: [{ productId: "p-1", qty: 10, unitPrice: 100 }],
  });
  assert.equal(received.error, undefined, received.error);
  const returned = createVendorReturn(received.db, SA, {
    vendorId: "v-1", receiptId: received.db.receipts[0].id, date: "2026-01-03",
    reason: "defective", receivedBy: "Store", notes: "",
    lines: [{ productId: "p-1", qty: 2, condition: "Defective" }],
  });
  assert.equal(returned.error, undefined, returned.error);
  const credited = markVendorCredit(returned.db, returned.db.returns[0].id, 300);
  assert.equal(credited.error, undefined, credited.error);

  const s = vendorStats(credited.db, "v-1");
  assert.equal(s.purchased, 1000);
  assert.equal(s.returnedValue, 200);
  assert.equal(s.credited, 300);
  assert.equal(s.netPayable, 500, "1000 - 200 returned - 300 credit");

  const overCredited = markVendorCredit(returned.db, returned.db.returns[0].id, 5000);
  assert.equal(vendorStats(overCredited.db, "v-1").netPayable, 0, "net payable must be floored at zero");
});

test("vendor UI omits payable columns while the pure helper keeps its calculations", () => {
  const vendorUi = around(compSrc, "const s = vendorStats(db, vd.id);", 0, 1000);
  assert.match(vendorUi, /money\(s\.purchased\)/);
  assert.doesNotMatch(vendorUi, /money\(s\.netPayable\)|money\(s\.returnedValue\)|money\(s\.credited\)/);
});

/* =========================================================
   3. Employee report issue counts
   ========================================================= */

test("employeeMovement derives open, returned and lost quantities from issue lines", () => {
  let db = fresh();
  const first = createIssue(db, SA, {
    recipientType: "Employee", usage: "Office", employeeId: "e-1", departmentId: "", officeId: "",
    recipientName: "", recipientOrg: "", event: "", purpose: "", date: "2026-01-05",
    issuedBy: "Store", handover: "Direct", intermediary: "", notes: "",
    lines: [{ productId: "p-1", qty: 10 }],
  });
  assert.equal(first.error, undefined, first.error);
  db = first.db;
  const partial = recordEmployeeReturn(db, SA, {
    employeeId: "e-1", date: "2026-01-06", reason: "partial", receivedBy: "Store", notes: "",
    lines: [{ productId: "p-1", qty: 4, condition: "Good" }],
  });
  assert.equal(partial.error, undefined, partial.error);
  db = partial.db;
  const second = createIssue(db, SA, {
    recipientType: "Employee", usage: "Office", employeeId: "e-1", departmentId: "", officeId: "",
    recipientName: "", recipientOrg: "", event: "", purpose: "", date: "2026-01-07",
    issuedBy: "Store", handover: "Direct", intermediary: "", notes: "",
    lines: [{ productId: "p-2", qty: 5 }],
  });
  assert.equal(second.error, undefined, second.error);
  db = second.db;
  const lost = recordEmployeeReturn(db, SA, {
    employeeId: "e-1", date: "2026-01-08", reason: "lost", receivedBy: "Store", notes: "",
    lines: [{ productId: "p-2", qty: 2, condition: "Lost" }],
  });
  assert.equal(lost.error, undefined, lost.error);

  const m = employeeMovement(lost.db, "e-1", { from: "2026-01-01", to: "2026-01-31" });
  assert.equal(m.issuedQty, 15);
  assert.equal(m.returnedQty, 4, "only the returned line qty counts");
  assert.equal(m.returnedValue, 4 * 350);
  assert.equal(m.lostQty, 2, "lost qty comes from the lost line field");
  assert.equal(m.lostValue, 2 * 65000);
  assert.equal(m.outstandingQty, 9, "(10-4) + (5-2), not whole-document counts");
});

test("employee report table shows lost quantities", () => {
  const block = around(compSrc, "Employee Movements", 0, 1200);
  assert.match(block, /m\.lostQty/);
  assert.match(block, /m\.lostValue/);
});

/* =========================================================
   4. Report distribution product filter
   ========================================================= */

test("distribution-by-use report applies the selected product filter", () => {
  const block = around(compSrc, "const monthIssues", 0, 700);
  assert.match(block, /productFilter/, "filtered issue rows must feed the distribution report");
  assert.match(block, /lines\.some\(\(l\) => l\.productId === productFilter\)/);
});

test("movement export (Excel/PDF) uses the same filtered rows as the table", () => {
  const block = around(compSrc, "file={`movement-${activeFrom}-to-${activeTo}`}", 0, 500);
  assert.match(block, /rows\.map/);
});

/* =========================================================
   5. Product CSV filters
   ========================================================= */

test("product export (Excel/PDF) contains only the visible filtered products", () => {
  const block = around(compSrc, 'file="products"', 0, 600);
  assert.match(block, /filtered\.map/);
  assert.doesNotMatch(block, /db\.products\.map/);
});

/* =========================================================
   6. Receiving effect loop
   ========================================================= */

test("multi-line receipt creates one correct ledger effect per product line", () => {
  const db = fresh();
  const r = createReceipt(db, SA, {
    vendorId: "v-1", date: "2026-01-02", invoiceNo: "INV-ML", challanNo: "CH-ML",
    challanImage: "", receivedBy: "Store", destination: "Main Store", notes: "",
    lines: [
      { productId: "p-1", qty: 7, unitPrice: 400 },
      { productId: "p-2", qty: 3, unitPrice: 60000 },
    ],
  });
  assert.equal(r.error, undefined, r.error);
  const before = stockMap(db.ledger);
  const after = stockMap(r.db.ledger);
  assert.equal(round3(after["p-1"]! - before["p-1"]!), 7);
  assert.equal(round3(after["p-2"]! - before["p-2"]!), 3);
  const receives = r.db.ledger.filter((e) => e.type === "Receive" && e.ref === r.db.receipts[0].no);
  assert.equal(receives.length, 2, "exactly one ledger entry per line");
  assert.deepEqual(receives.map((e) => e.productId), ["p-1", "p-2"]);
  assert.equal(r.db.products.find((p) => p.id === "p-1")!.unitCost, 400);
  assert.equal(r.db.products.find((p) => p.id === "p-2")!.unitCost, 60000);
});

test("createReceipt rejects unknown product IDs instead of writing an orphan ledger effect", () => {
  const db = fresh();
  const r = createReceipt(db, SA, {
    vendorId: "v-1", date: "2026-01-02", invoiceNo: "INV-GHOST", challanNo: "CH-GHOST",
    challanImage: "", receivedBy: "Store", destination: "Main Store", notes: "",
    lines: [
      { productId: "p-1", qty: 2, unitPrice: 100 },
      { productId: "p-ghost", qty: 4, unitPrice: 100 },
    ],
  });
  assert.ok(r.error, "unknown product must be rejected");
  assert.equal(r.db.ledger.length, db.ledger.length, "failed receipt must not write ledger entries");
});

test("finalizing a receipt that already has stock entries cannot apply them twice", () => {
  const db = fresh();
  db.settings.approvals.receipt = true;
  const pending = createReceipt(db, MGR, {
    vendorId: "v-1", date: "2026-01-02", invoiceNo: "INV-DUP", challanNo: "CH-DUP",
    challanImage: "", receivedBy: "Store", destination: "Main Store", notes: "",
    lines: [{ productId: "p-1", qty: 5, unitPrice: 100 }],
  });
  assert.equal(pending.error, undefined, pending.error);
  const ap = pending.db.approvals[0];
  assert.ok(ap, "approval request expected");
  const preApplied = {
    ...pending.db,
    ledger: [...pending.db.ledger, led("p-1", "Receive", 5, pending.db.receipts[0].no, "v-1", "Store", "pre-existing", "2026-01-02")],
  };
  const ledgerCount = preApplied.ledger.length;
  const approved = decideApproval(preApplied, ap.id, "Approved", SA, true, "");
  assert.ok(approved.error, "duplicate finalization must be rejected");
  assert.equal(approved.db.ledger.length, ledgerCount, "no second stock effect");
});

/* =========================================================
   7. Reversals and related operations
   ========================================================= */

test("reverseIssue restores only outstanding qty when a line was lost", () => {
  const issued = createIssue(fresh(), SA, {
    recipientType: "Employee", usage: "Office", employeeId: "e-1", departmentId: "", officeId: "",
    recipientName: "", recipientOrg: "", event: "", purpose: "", date: "2026-01-05",
    issuedBy: "Store", handover: "Direct", intermediary: "", notes: "",
    lines: [{ productId: "p-1", qty: 5 }],
  });
  assert.equal(issued.error, undefined, issued.error);
  const lost = recordEmployeeReturn(issued.db, SA, {
    employeeId: "e-1", date: "2026-01-06", reason: "lost in transit", receivedBy: "Store", notes: "",
    lines: [{ productId: "p-1", qty: 2, condition: "Lost" }],
  });
  assert.equal(lost.error, undefined, lost.error);
  const afterIssue = stockMap(lost.db.ledger)["p-1"]!;
  const reversed = reverseIssue(lost.db, issued.db.issues[0].id, "Owner", "cancelled");
  assert.equal(reversed.error, undefined, reversed.error);
  assert.equal(stockMap(reversed.db.ledger)["p-1"]!, afterIssue + 3, "lost 2 must not be restored again");
  const issue = reversed.db.issues.find((i) => i.id === issued.db.issues[0].id)!;
  assert.equal(issue.status, "Reversed");
  assert.equal(issue.lines[0].lostQty, 2, "lost line field is preserved");
});

test("inspectReturn reject restores possession and marks the return rejected", () => {
  const issued = createIssue(fresh(), SA, {
    recipientType: "Employee", usage: "Office", employeeId: "e-1", departmentId: "", officeId: "",
    recipientName: "", recipientOrg: "", event: "", purpose: "", date: "2026-01-05",
    issuedBy: "Store", handover: "Direct", intermediary: "", notes: "",
    lines: [{ productId: "p-1", qty: 4 }],
  }).db;
  const returned = recordEmployeeReturn(issued, SA, {
    employeeId: "e-1", date: "2026-01-06", reason: "damaged", receivedBy: "Store", notes: "",
    lines: [{ productId: "p-1", qty: 3, condition: "Damaged" }],
  });
  assert.equal(returned.error, undefined, returned.error);
  assert.equal(returned.db.returns[0].status, "Pending Inspection");
  const inspected = inspectReturn(returned.db, returned.db.returns[0].id, "Reject", "Owner");
  assert.equal(inspected.error, undefined, inspected.error);
  assert.equal(inspected.db.returns[0].status, "Rejected");
  assert.equal(employeePossession(inspected.db, "e-1").reduce((s, r) => s + r.open, 0), 4);
});

test("multi-line vendor return and credit stay internally consistent", () => {
  const received = createReceipt(fresh(), SA, {
    vendorId: "v-2", date: "2026-01-02", invoiceNo: "INV-VR", challanNo: "CH-VR",
    challanImage: "", receivedBy: "Store", destination: "Main Store", notes: "",
    lines: [
      { productId: "p-1", qty: 4, unitPrice: 100 },
      { productId: "p-2", qty: 2, unitPrice: 500 },
    ],
  });
  assert.equal(received.error, undefined, received.error);
  const vr = createVendorReturn(received.db, SA, {
    vendorId: "v-2", receiptId: received.db.receipts[0].id, date: "2026-01-03",
    reason: "wrong items", receivedBy: "Store", notes: "",
    lines: [
      { productId: "p-1", qty: 1, condition: "Wrong Item" },
      { productId: "p-2", qty: 1, condition: "Wrong Item" },
    ],
  });
  assert.equal(vr.error, undefined, vr.error);
  assert.equal(vr.db.returns[0].status, "Returned to Vendor");
  assert.equal(vr.db.ledger.filter((e) => e.type === "Vendor Return").length, 2);
  const credited = markVendorCredit(vr.db, vr.db.returns[0].id, 600);
  assert.equal(credited.error, undefined, credited.error);
  assert.equal(credited.db.returns[0].status, "Credited");
  assert.equal(credited.db.returns[0].creditAmount, 600);
});

/* =========================================================
   8. Server-side state validation
   ========================================================= */

function stateWithDocuments(): Db {
  const d = fresh();
  d.receipts.push({
    id: "rc-1", no: "GRN-V-1", date: "2026-01-01", vendorId: "v-1", invoiceNo: "", challanNo: "C1",
    challanImage: "", receivedBy: "Store", destination: "Main Store", notes: "",
    lines: [{ productId: "p-1", qty: 2, unitPrice: 10 }], status: "Received", createdBy: "Owner",
  });
  d.issues.push({
    id: "is-1", no: "ISS-V-1", date: "2026-01-02", recipientType: "Employee", usage: "Office",
    employeeId: "e-1", departmentId: "", recipientName: "", recipientOrg: "", event: "", purpose: "",
    lines: [{ productId: "p-1", qty: 1, unitCost: 10, returnedQty: 0, lostQty: 0 }],
    issuedBy: "Store", handover: "Direct", intermediary: "", notes: "", status: "Completed", pin: "",
    ackAt: "", ackBy: "", createdBy: "Owner",
  });
  d.returns.push({
    id: "rt-1", no: "RET-V-1", date: "2026-01-03", source: "Vendor", employeeId: "", vendorId: "v-1",
    receiptId: "rc-1", lines: [{ productId: "p-1", qty: 1, condition: "Defective", alloc: [] }],
    reason: "defect", receivedBy: "Store", notes: "", status: "Returned to Vendor", creditAmount: 10,
    inspection: "", createdBy: "Owner",
  });
  d.adjustments.push({
    id: "adj-1", no: "ADJ-V-1", date: "2026-01-04", productId: "p-2", kind: "Decrease", qty: 1,
    reason: "test", by: "Owner", status: "Applied",
  });
  d.damages.push({
    id: "dm-1", date: "2026-01-05", productId: "p-3", qty: 1, kind: "Damage", source: "Stock",
    employeeId: "", reference: "ADJ-V-1", reason: "test", by: "Owner", value: 180,
  });
  d.audit.push({
    id: "a-1", at: "2026-01-05T00:00:00.000Z", userId: "sa", userName: "Owner", role: "Super Admin",
    module: "Test", action: "seed", detail: "",
  });
  return d;
}

test("validateState accepts legacy states without optional identity fields", () => {
  const d = fresh();
  d.users = d.users.map((u) => {
    const copy: Record<string, unknown> = { ...u };
    delete copy.username;
    delete copy.email;
    return copy as AppUser;
  });
  assert.deepEqual(validateState(d), { ok: true });
  assert.deepEqual(validateState(stateWithDocuments()), { ok: true });
});

test("validateState rejects broken document references, duplicates, statuses and values", () => {
  const cases: [string, (d: Db) => void][] = [
    ["unknown receipt vendor", (d) => { d.receipts[0].vendorId = "v-ghost"; }],
    ["unknown issue product", (d) => { d.issues[0].lines[0].productId = "p-ghost"; }],
    ["unknown return employee", (d) => {
      d.returns[0] = { ...d.returns[0], source: "Employee", employeeId: "e-ghost", vendorId: "" };
    }],
    ["unknown adjustment product", (d) => { d.adjustments[0].productId = "p-ghost"; }],
    ["unknown damage product", (d) => { d.damages[0].productId = "p-ghost"; }],
    ["duplicate receipt number", (d) => { d.receipts.push({ ...d.receipts[0], id: "rc-2" }); }],
    ["duplicate issue number", (d) => { d.issues.push({ ...d.issues[0], id: "is-2" }); }],
    ["duplicate return number", (d) => { d.returns.push({ ...d.returns[0], id: "rt-2" }); }],
    ["duplicate adjustment number", (d) => { d.adjustments.push({ ...d.adjustments[0], id: "adj-2" }); }],
    ["invalid issue status", (d) => { d.issues[0].status = "Bogus" as never; }],
    ["negative receipt qty", (d) => { d.receipts[0].lines[0].qty = -1; }],
    ["negative credit", (d) => { d.returns[0].creditAmount = -1; }],
    ["duplicate audit id", (d) => { d.audit.push({ ...d.audit[0] }); }],
  ];
  for (const [name, mutate] of cases) {
    const d = stateWithDocuments();
    mutate(d);
    assert.equal(validateState(d).ok, false, `must reject: ${name}`);
  }
});

/* =========================================================
   9. Accessibility / dead UI copy
   ========================================================= */

test("dialog cards provide focus management and Escape/focus-trap behaviour", () => {
  const card = around(compSrc, "export function Card", 0, 2200);
  assert.match(card, /role: "dialog"/);
  assert.match(card, /Escape/);
  assert.match(card, /Tab/);
  assert.match(card, /querySelectorAll/);
  assert.match(card, /\.focus\(\)/);
  assert.match(card, /onClose/);
});

test("unwrapped inputs and selects have accessible names", () => {
  assert.match(around(compSrc, "export function SearchBox", 0, 450), /aria-label=\{placeholder\}/);
  const lineEditor = around(compSrc, "export function LineEditor", 0, 2300);
  assert.match(lineEditor, /aria-label=\{`Product line/);
  assert.match(lineEditor, /aria-label=\{`Quantity line/);
  assert.match(lineEditor, /aria-label=\{`Condition line/);
  assert.match(around(compSrc, 'placeholder="PIN"', 200, 160), /aria-label="Acknowledgement PIN"/);
  assert.match(around(compSrc, 'placeholder="Credit', 200, 220), /aria-label=\{`Credit amount/);
  assert.match(around(compSrc, 'placeholder="Count"', 300, 120), /aria-label=\{`Counted stock for/);
  assert.match(around(compSrc, "value={usageFilter}", 160, 100), /aria-label="Filter distributions by use"/);
  assert.match(compSrc, /aria-label="Stock history product filter"/);
  assert.match(compSrc, /aria-label="Report product"/);
  assert.match(compSrc, /aria-label="Report employee"/);
  assert.match(compSrc, /aria-label="Report vendor"/);
});

test("destructive actions explain their consequence in confirmation copy", () => {
  assert.match(around(compSrc, "<Undo2 size={14} /> Reverse", 700, 500), /window\.confirm/);
  assert.match(compSrc, /restores? .* outstanding stock/i);
  assert.match(compSrc, /no longer be available for new distributions/i);
  assert.match(compSrc, /no longer be selectable for new receipts/i);
  assert.match(compSrc, /cannot be restocked from this return/i);
  assert.match(compSrc, /closes the return as Credited/i);
  assert.match(compSrc, /cannot be credited again/i);
});

test("developer/demo labels are removed from functional UI", () => {
  assert.doesNotMatch(compSrc, /Demo PIN/);
});
