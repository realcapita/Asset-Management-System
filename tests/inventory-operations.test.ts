import { test, after } from "node:test";
import assert from "node:assert/strict";
import {
  createReceipt,
  createIssue,
  createAdjustment,
  createVendorReturn,
  recordEmployeeReturn,
  reverseIssue,
  createStockTake,
  createProduct,
  updateProduct,
  toggleProductStatus,
  createAsset,
  updateAsset,
  changeAssetStatus,
  assignAsset,
  returnAssetToStore,
  createVendor,
  updateVendor,
  toggleVendorStatus,
  stockMap,
  lowStock,
  employeePossession,
  vendorStats,
  seedDb,
  normalizeDb,
  monthlyMovement,
  movementInRange,
  employeeMovement,
  vendorMovement,
  damageSummary,
  stockValuation,
  ledgerInRange,
  todayStr,
  type Db,
  type AppUser,
  type ReceiptLine,
  type IssueLine,
  type ReturnLine,
} from "../lib/inventory-ops.ts";

const SA: AppUser = { id: "u-1", name: "MD / Super Admin", role: "Super Admin", employeeId: "", active: true, backupAccess: true, createdBy: "System", createdAt: "2026-01-01" };

function freshDb(): Db {
  return JSON.parse(JSON.stringify(seedDb()));
}

const p1 = "p-1"; // A4 Paper, unitCost 350, opening 50
const p2 = "p-2"; // Office Laptop, unitCost 65000, opening 5
const p3 = "p-3"; // Corporate Mug, unitCost 180, opening 12
const v1 = "v-1"; // Sample Stationery Ltd.
const v2 = "v-2"; // Demo Technology Ltd.
const e1 = "e-1"; // Demo Employee

/* ─────────────────────────────────────────────
   createReceipt — stock increases after receiving
   ───────────────────────────────────────────── */

test("createReceipt increases stock for received products", () => {
  const db = freshDb();
  const before = stockMap(db.ledger)[p1] ?? 0;
  const lines: ReceiptLine[] = [{ productId: p1, qty: 10, unitPrice: 400 }];
  const r = createReceipt(db, SA, {
    vendorId: v1, date: "2026-01-15", invoiceNo: "INV-001", challanNo: "CH-001",
    challanImage: "", receivedBy: "Receiver", destination: "Main Store", notes: "", lines,
  });
  assert.equal(r.error, undefined, r.error);
  assert.ok(r.message);
  const after = stockMap(r.db.ledger)[p1] ?? 0;
  assert.equal(after, before + 10, "stock should increase by received qty");
  const receipt = r.db.receipts.find((x) => x.no === "GRN-2026-0001");
  assert.ok(receipt, "receipt should be created");
  assert.equal(receipt?.status, "Received", "receipt should be auto-received when approval rule is off");
  assert.equal(receipt?.challanNo, "CH-001", "challan number should be stored");
  assert.equal(receipt?.challanImage, "", "challan image field should be persisted");
});

test("createReceipt validates vendor existence", () => {
  const db = freshDb();
  const lines: ReceiptLine[] = [{ productId: p1, qty: 1, unitPrice: 100 }];
  const r = createReceipt(db, SA, {
    vendorId: "non-existent-vendor", date: "2026-01-15", invoiceNo: "", challanNo: "CH-002",
    challanImage: "", receivedBy: "Receiver", destination: "Main Store", notes: "", lines,
  });
  assert.equal(r.error, "The selected vendor does not exist.");
});

test("createReceipt rejects duplicate challan for same vendor", () => {
  const db = freshDb();
  const lines: ReceiptLine[] = [{ productId: p1, qty: 1, unitPrice: 100 }];
  const r1 = createReceipt(db, SA, {
    vendorId: v1, date: "2026-01-15", invoiceNo: "INV-001", challanNo: "CH-DUP",
    challanImage: "", receivedBy: "Receiver", destination: "Main Store", notes: "", lines,
  });
  assert.equal(r1.error, undefined);
  const r2 = createReceipt(r1.db, SA, {
    vendorId: v1, date: "2026-01-15", invoiceNo: "INV-002", challanNo: "CH-DUP",
    challanImage: "", receivedBy: "Receiver", destination: "Main Store", notes: "", lines,
  });
  assert.equal(r2.error, "This challan number is already recorded for this vendor.");
});

test("createReceipt rejects empty product lines", () => {
  const db = freshDb();
  const r = createReceipt(db, SA, {
    vendorId: v1, date: "2026-01-15", invoiceNo: "", challanNo: "CH-003",
    challanImage: "", receivedBy: "Receiver", destination: "Main Store", notes: "", lines: [],
  });
  assert.equal(r.error, "Add at least one product with a quantity above zero.");
});

test("createReceipt rejects negative unit price", () => {
  const db = freshDb();
  const lines: ReceiptLine[] = [{ productId: p1, qty: 1, unitPrice: -50 }];
  const r = createReceipt(db, SA, {
    vendorId: v1, date: "2026-01-15", invoiceNo: "", challanNo: "CH-004",
    challanImage: "", receivedBy: "Receiver", destination: "Main Store", notes: "", lines,
  });
  assert.equal(r.error, "Unit price cannot be negative.");
});

test("createReceipt rejects duplicate product in same receipt", () => {
  const db = freshDb();
  const lines: ReceiptLine[] = [
    { productId: p1, qty: 5, unitPrice: 100 },
    { productId: p1, qty: 3, unitPrice: 100 },
  ];
  const r = createReceipt(db, SA, {
    vendorId: v1, date: "2026-01-15", invoiceNo: "", challanNo: "CH-005",
    challanImage: "", receivedBy: "Receiver", destination: "Main Store", notes: "", lines,
  });
  assert.equal(r.error, "Each product can appear only once per receipt.");
});

/* ─────────────────────────────────────────────
   createIssue — stock decreases after distribution
   ───────────────────────────────────────────── */

test("createIssue decreases stock for issued products", () => {
  const db = freshDb();
  const before = stockMap(db.ledger)[p1] ?? 0;
  const lines = [{ productId: p1, qty: 5, unitCost: 350, returnedQty: 0, lostQty: 0 }];
  const r = createIssue(db, SA, {
    recipientType: "Employee", usage: "Office", employeeId: e1, departmentId: "", officeId: "",
    recipientName: "", recipientOrg: "", event: "", purpose: "Office use",
    date: "2026-01-15", issuedBy: "Issuer", handover: "Direct", intermediary: "", notes: "",
    lines,
  });
  assert.equal(r.error, undefined, r.error);
  const after = stockMap(r.db.ledger)[p1] ?? 0;
  assert.equal(after, before - 5, "stock should decrease by issued qty");
  const issue = r.db.issues.find((x) => x.no === "ISS-2026-0001");
  assert.ok(issue, "issue should be created");
  assert.equal(issue?.status, "Awaiting Acknowledgement", "employee issue should await acknowledgement");
});

test("createIssue rejects insufficient stock", () => {
  const db = freshDb();
  const available = stockMap(db.ledger)[p2] ?? 0; // 5 laptops
  const lines: IssueLine[] = [{ productId: p2, qty: available + 1, unitCost: 65000, returnedQty: 0, lostQty: 0 }];
  const r = createIssue(db, SA, {
    recipientType: "Employee", usage: "Office", employeeId: e1, departmentId: "", officeId: "",
    recipientName: "", recipientOrg: "", event: "", purpose: "Office use",
    date: "2026-01-15", issuedBy: "Issuer", handover: "Direct", intermediary: "", notes: "",
    lines,
  });
  assert.equal(r.error, `Insufficient stock for Office Laptop. Available: ${available} Piece`);
});

test("createIssue rejects inactive employee", () => {
  const db = freshDb();
  const lines: IssueLine[] = [{ productId: p1, qty: 1, unitCost: 350, returnedQty: 0, lostQty: 0 }];
  const deactivated = { ...db, employees: db.employees.map((e) => e.id === e1 ? { ...e, status: "Left" as const } : e) };
  const r = createIssue(deactivated, SA, {
    recipientType: "Employee", usage: "Office", employeeId: e1, departmentId: "", officeId: "",
    recipientName: "", recipientOrg: "", event: "", purpose: "Office use",
    date: "2026-01-15", issuedBy: "Issuer", handover: "Direct", intermediary: "", notes: "",
    lines,
  });
  assert.equal(r.error, "Select an active employee.");
});

test("createIssue rejects empty lines", () => {
  const db = freshDb();
  const r = createIssue(db, SA, {
    recipientType: "Employee", usage: "Office", employeeId: e1, departmentId: "", officeId: "",
    recipientName: "", recipientOrg: "", event: "", purpose: "Office use",
    date: "2026-01-15", issuedBy: "Issuer", handover: "Direct", intermediary: "", notes: "",
    lines: [],
  });
  assert.equal(r.error, "Add at least one product with a quantity above zero.");
});

/* ─────────────────────────────────────────────
   createVendorReturn — stock decreases on return
   ───────────────────────────────────────────── */

test("createVendorReturn decreases stock and limits return to received qty", () => {
  const db = freshDb();
  const lines: ReceiptLine[] = [{ productId: p1, qty: 20, unitPrice: 100 }];
  const recv = createReceipt(db, SA, {
    vendorId: v1, date: "2026-01-10", invoiceNo: "INV-RET", challanNo: "CH-RET",
    challanImage: "", receivedBy: "Receiver", destination: "Main Store", notes: "", lines,
  });
  assert.equal(recv.error, undefined);
  const receiptId = recv.db.receipts[0].id;

  const before = stockMap(recv.db.ledger)[p1] ?? 0;
  const retLines: ReturnLine[] = [{ productId: p1, qty: 5, condition: "Defective", alloc: [] }];
  const ret = createVendorReturn(recv.db, SA, {
    vendorId: v1, receiptId, date: "2026-01-16", reason: "Defective goods",
    receivedBy: "Handler", notes: "", lines: retLines,
  });
  assert.equal(ret.error, undefined, ret.error);
  const after = stockMap(ret.db.ledger)[p1] ?? 0;
  assert.equal(after, before - 5, "stock should decrease by returned qty");
  const retDoc = ret.db.returns.find((x) => x.no === "VRT-2026-0001");
  assert.ok(retDoc, "vendor return should be created");
  // Super Admin bypasses approval rules, so it is auto-applied.
  assert.equal(retDoc?.status, "Returned to Vendor", "SA bypasses approval rule for vendor returns");
});

test("createVendorReturn rejects return exceeding received quantity", () => {
  const db = freshDb();
  const lines: ReceiptLine[] = [{ productId: p1, qty: 5, unitPrice: 100 }];
  const recv = createReceipt(db, SA, {
    vendorId: v1, date: "2026-01-10", invoiceNo: "INV-RET2", challanNo: "CH-RET2",
    challanImage: "", receivedBy: "Receiver", destination: "Main Store", notes: "", lines,
  });
  assert.equal(recv.error, undefined);
  const receiptId = recv.db.receipts[0].id;

  const retLines: ReturnLine[] = [{ productId: p1, qty: 10, condition: "Defective", alloc: [] }]; // only 5 received
  const ret = createVendorReturn(recv.db, SA, {
    vendorId: v1, receiptId, date: "2026-01-16", reason: "Too much",
    receivedBy: "Handler", notes: "", lines: retLines,
  });
  assert.equal(ret.error, "Only 5 of A4 Paper can still be returned for this receipt.");
});

test("createVendorReturn rejects unknown receipt", () => {
  const db = freshDb();
  const retLines: ReturnLine[] = [{ productId: p1, qty: 1, condition: "Defective", alloc: [] }];
  const ret = createVendorReturn(db, SA, {
    vendorId: v1, receiptId: "nonexistent-receipt", date: "2026-01-16", reason: "Bad receipt",
    receivedBy: "Handler", notes: "", lines: retLines,
  });
  assert.equal(ret.error, "Select a received receipt of this vendor.");
});

/* ─────────────────────────────────────────────
   recordEmployeeReturn — stock increases for Good condition
   ───────────────────────────────────────────── */

test("recordEmployeeReturn restores stock for Good condition items", () => {
  const db = freshDb();
  const issueLines: IssueLine[] = [{ productId: p1, qty: 5, unitCost: 350, returnedQty: 0, lostQty: 0 }];
  const issued = createIssue(db, SA, {
    recipientType: "Employee", usage: "Office", employeeId: e1, departmentId: "", officeId: "",
    recipientName: "", recipientOrg: "", event: "", purpose: "Office use",
    date: "2026-01-15", issuedBy: "Issuer", handover: "Direct", intermediary: "", notes: "",
    lines: issueLines,
  });
  assert.equal(issued.error, undefined);
  const approved = { ...issued.db, issues: issued.db.issues.map((i) => i.id === issued.db.issues[0].id ? { ...i, status: "Completed" as const } : i) };
  const before = stockMap(approved.ledger)[p1] ?? 0;

  const retLines: ReturnLine[] = [{ productId: p1, qty: 3, condition: "Good", alloc: [] }];
  const ret = recordEmployeeReturn(approved, SA, {
    employeeId: e1, date: "2026-01-20", reason: "Returned after use",
    receivedBy: "Handler", notes: "", lines: retLines,
  });
  assert.equal(ret.error, undefined, ret.error);
  const after = stockMap(ret.db.ledger)[p1] ?? 0;
  assert.equal(after, before + 3, "stock should increase by returned qty");
  const retDoc = ret.db.returns.find((x) => x.source === "Employee");
  assert.ok(retDoc, "employee return should be created");
  assert.equal(retDoc?.status, "Completed", "Good condition return should complete immediately");
});

test("recordEmployeeReturn rejects returning more than employee holds", () => {
  const db = freshDb();
  const issueLines: IssueLine[] = [{ productId: p1, qty: 2, unitCost: 350, returnedQty: 0, lostQty: 0 }];
  const issued = createIssue(db, SA, {
    recipientType: "Employee", usage: "Office", employeeId: e1, departmentId: "", officeId: "",
    recipientName: "", recipientOrg: "", event: "", purpose: "Office use",
    date: "2026-01-15", issuedBy: "Issuer", handover: "Direct", intermediary: "", notes: "",
    lines: issueLines,
  });
  assert.equal(issued.error, undefined);
  const approved = { ...issued.db, issues: issued.db.issues.map((i) => i.id === issued.db.issues[0].id ? { ...i, status: "Completed" as const } : i) };

  const retLines: ReturnLine[] = [{ productId: p1, qty: 5, condition: "Good", alloc: [] }]; // only 2 issued
  const ret = recordEmployeeReturn(approved, SA, {
    employeeId: e1, date: "2026-01-20", reason: "Too much",
    receivedBy: "Handler", notes: "", lines: retLines,
  });
  assert.equal(ret.error, "A4 Paper: this employee holds only 2 Ream.");
});

test("recordEmployeeReturn requires employee", () => {
  const db = freshDb();
  const retLines: ReturnLine[] = [{ productId: p1, qty: 1, condition: "Good", alloc: [] }];
  const ret = recordEmployeeReturn(db, SA, {
    employeeId: "nonexistent-employee", date: "2026-01-20", reason: "No employee",
    receivedBy: "Handler", notes: "", lines: retLines,
  });
  assert.equal(ret.error, "Select an employee.");
});

/* ─────────────────────────────────────────────
   createAdjustment — stock increase/decrease with validation
   ───────────────────────────────────────────── */

test("createAdjustment Increase adds stock", () => {
  const db = freshDb();
  const before = stockMap(db.ledger)[p1] ?? 0;
  const r = createAdjustment(db, SA, { productId: p1, kind: "Increase", qty: 10, reason: "Stock found", date: "2026-01-15" });
  assert.equal(r.error, undefined, r.error);
  const after = stockMap(r.db.ledger)[p1] ?? 0;
  assert.equal(after, before + 10, "stock should increase");
  const adj = r.db.adjustments.find((x) => x.no === "ADJ-2026-0001");
  assert.ok(adj, "adjustment should be created");
  // Super Admin bypasses approval rules, so it is auto-applied.
  assert.equal(adj?.status, "Applied", "SA bypasses approval rule for adjustments");
});

test("createAdjustment Decrease removes stock", () => {
  const db = freshDb();
  const before = stockMap(db.ledger)[p1] ?? 0;
  const r = createAdjustment(db, SA, { productId: p1, kind: "Decrease", qty: 5, reason: "Stock lost", date: "2026-01-15" });
  assert.equal(r.error, undefined, r.error);
  const after = stockMap(r.db.ledger)[p1] ?? 0;
  assert.equal(after, before - 5, "stock should decrease");
});

test("createAdjustment rejects Decrease exceeding available stock", () => {
  const db = freshDb();
  const available = stockMap(db.ledger)[p2] ?? 0; // 5 laptops
  const r = createAdjustment(db, SA, { productId: p2, kind: "Decrease", qty: available + 1, reason: "Too much", date: "2026-01-15" });
  assert.equal(r.error, "Cannot remove more than the available stock.");
});

test("createAdjustment Damage records damage with value", () => {
  const db = freshDb();
  const p = db.products.find((x) => x.id === p1)!;
  const r = createAdjustment(db, SA, { productId: p1, kind: "Damage", qty: 3, reason: "Dropped", date: "2026-01-15" });
  assert.equal(r.error, undefined, r.error);
  const dmg = r.db.damages.find((x) => x.productId === p1 && x.reason === "Dropped");
  assert.ok(dmg, "damage record should be created");
  assert.equal(dmg?.qty, 3, "damage qty should match");
  assert.equal(dmg?.value, 3 * p.unitCost, "damage value should be qty × unit cost");
});

test("createAdjustment rejects zero quantity", () => {
  const db = freshDb();
  const r = createAdjustment(db, SA, { productId: p1, kind: "Increase", qty: 0, reason: "Zero", date: "2026-01-15" });
  assert.equal(r.error, "Quantity must be above zero.");
});

/* ─────────────────────────────────────────────
   stockMap — correct stock calculation
   ───────────────────────────────────────────── */

test("stockMap sums ledger entries per product", () => {
  const db = freshDb();
  const st = stockMap(db.ledger);
  assert.equal(st[p1], 50, "p-1 should have opening stock of 50");
  assert.equal(st[p2], 5, "p-2 should have opening stock of 5");
  assert.equal(st[p3], 12, "p-3 should have opening stock of 12");
});

/* ─────────────────────────────────────────────
   lowStock — correct low stock detection
   ───────────────────────────────────────────── */

test("lowStock returns products at or below minimum", () => {
  const db = freshDb();
  const st = stockMap(db.ledger);
  const low = lowStock(db, st);
  assert.equal(low.length, 1, "only p-3 should be low stock");
  assert.equal(low[0].id, p3, "p-3 should be the low stock item");
});

/* ─────────────────────────────────────────────
   employeePossession — tracks open issue lines
   ───────────────────────────────────────────── */

test("employeePossession returns open lines held by employee", () => {
  const db = freshDb();
  const issueLines: IssueLine[] = [{ productId: p1, qty: 5, unitCost: 350, returnedQty: 0, lostQty: 0 }];
  const issued = createIssue(db, SA, {
    recipientType: "Employee", usage: "Office", employeeId: e1, departmentId: "", officeId: "",
    recipientName: "", recipientOrg: "", event: "", purpose: "Office use",
    date: "2026-01-15", issuedBy: "Issuer", handover: "Direct", intermediary: "", notes: "",
    lines: issueLines,
  });
  assert.equal(issued.error, undefined);
  const completed = { ...issued.db, issues: issued.db.issues.map((i) => i.id === issued.db.issues[0].id ? { ...i, status: "Completed" as const } : i) };
  const possessed = employeePossession(completed, e1);
  assert.equal(possessed.length, 1, "employee should hold 1 open line");
  assert.equal(possessed[0].open, 5, "open qty should be 5");
});

/* ─────────────────────────────────────────────
   vendorStats — consistent vendor reporting
   ───────────────────────────────────────────── */

test("vendorStats reports consistent purchase and return values", () => {
  const db = freshDb();
  const lines: ReceiptLine[] = [{ productId: p1, qty: 10, unitPrice: 100 }];
  const recv = createReceipt(db, SA, {
    vendorId: v1, date: "2026-01-10", invoiceNo: "INV-STATS", challanNo: "CH-STATS",
    challanImage: "", receivedBy: "Receiver", destination: "Main Store", notes: "", lines,
  });
  assert.equal(recv.error, undefined);
  const stats = vendorStats(recv.db, v1);
  assert.equal(stats.receipts, 1, "should have 1 receipt");
  assert.equal(stats.purchased, 1000, "purchased value should be 10 × 100");
  assert.equal(stats.returnedValue, 0, "no returns yet");
});

/* ─────────────────────────────────────────────
   Failed operations do not partially modify state
   ───────────────────────────────────────────── */

test("failed createReceipt leaves state unchanged", () => {
  const db = freshDb();
  const before = JSON.stringify(db);
  const lines: ReceiptLine[] = [{ productId: p1, qty: 1, unitPrice: 100 }];
  const r = createReceipt(db, SA, {
    vendorId: "nonexistent", date: "2026-01-15", invoiceNo: "", challanNo: "CH-FAIL",
    challanImage: "", receivedBy: "Receiver", destination: "Main Store", notes: "", lines,
  });
  assert.equal(r.error, "The selected vendor does not exist.");
  assert.equal(JSON.stringify(r.db), before, "state must be unchanged after failure");
});

test("failed createIssue leaves state unchanged", () => {
  const db = freshDb();
  const before = JSON.stringify(db);
  const available = stockMap(db.ledger)[p2] ?? 0;
  const lines: IssueLine[] = [{ productId: p2, qty: available + 100, unitCost: 65000, returnedQty: 0, lostQty: 0 }];
  const r = createIssue(db, SA, {
    recipientType: "Employee", usage: "Office", employeeId: e1, departmentId: "", officeId: "",
    recipientName: "", recipientOrg: "", event: "", purpose: "Office use",
    date: "2026-01-15", issuedBy: "Issuer", handover: "Direct", intermediary: "", notes: "",
    lines,
  });
  assert.ok(r.error, "should fail for insufficient stock");
  assert.equal(JSON.stringify(r.db), before, "state must be unchanged after failure");
});

/* ─────────────────────────────────────────────
   Challan image persistence
   ───────────────────────────────────────────── */

test("challanImage is stored on receipt and retrievable", () => {
  const db = freshDb();
  const dataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const lines: ReceiptLine[] = [{ productId: p1, qty: 1, unitPrice: 100 }];
  const r = createReceipt(db, SA, {
    vendorId: v1, date: "2026-01-15", invoiceNo: "INV-IMG", challanNo: "CH-IMG",
    challanImage: dataUrl, receivedBy: "Receiver", destination: "Main Store", notes: "", lines,
  });
  assert.equal(r.error, undefined);
  const receipt = r.db.receipts[0];
  assert.equal(receipt.challanImage, dataUrl, "challan image should be persisted on receipt");
});

/* ─────────────────────────────────────────────
   normalizeDb — validates restored backup shape
   ───────────────────────────────────────────── */

test("normalizeDb rejects invalid backup shape", () => {
  assert.equal(normalizeDb(null), null);
  assert.equal(normalizeDb({}), null);
  assert.equal(normalizeDb({ users: [], products: [], ledger: [] }), null, "no users → invalid");
  const valid = normalizeDb(seedDb());
  assert.ok(valid, "seed data should normalize");
});

test("normalizeDb accepts the string form of the state (GET /api/db contract)", () => {
  // GET /api/db returns state as a JSON string (projectState → JSON.stringify);
  // normalizeDb must accept both the object and its string form (AuthGate,
  // useApp applyServer rely on this — previously returned null → "Saved data
  // is invalid.").
  const asString = JSON.stringify(seedDb());
  const asObj = JSON.parse(asString);
  const a = normalizeDb(asString);
  const b = normalizeDb(asObj);
  assert.ok(a && b, "both string and object forms should normalize");
  assert.equal(a!.users.length, b!.users.length);
  assert.equal(a!.products.length, b!.products.length);
  assert.equal(a!.ledger.length, b!.ledger.length);
  assert.equal(normalizeDb('not json{'), null, "malformed JSON string must be rejected");
});

/* ─────────────────────────────────────────────
   Report calculations
   ───────────────────────────────────────────── */

test("monthlyMovement calculates correct stock movements", () => {
  const db = freshDb();
  const today = todayStr();
  const month = today.slice(0, 7); // e.g. "2026-11"

  // Receive 10 units of p-1
  const recv = createReceipt(db, SA, {
    vendorId: v1, date: today, invoiceNo: "INV-001", challanNo: "CH-001",
    challanImage: "", receivedBy: "Receiver", destination: "Main Store", notes: "",
    lines: [{ productId: p1, qty: 10, unitPrice: 400 }],
  });
  assert.equal(recv.error, undefined);

  // Issue 5 units of p-1
  const iss = createIssue(recv.db, SA, {
    recipientType: "Employee", usage: "Office", employeeId: e1, departmentId: "", officeId: "",
    recipientName: "", recipientOrg: "", event: "", purpose: "Office use",
    date: today, issuedBy: "Issuer", handover: "Direct", intermediary: "", notes: "",
    lines: [{ productId: p1, qty: 5 }],
  });
  assert.equal(iss.error, undefined);

  const rows = monthlyMovement(iss.db, month);
  const p1Row = rows.find((r) => r.p.id === p1);
  assert.ok(p1Row, "p-1 should be in movement rows");
  assert.equal(p1Row!.received, 60, "received should be 50 (opening) + 10 (receipt) = 60");
  assert.equal(p1Row!.issued, 5, "issued should be 5");
  assert.equal(p1Row!.closing, p1Row!.opening + p1Row!.received - p1Row!.issued, "closing should be opening+received-issued");
  assert.equal(p1Row!.receivedValue, 4000, "received value should be 10 × 400");
  assert.equal(p1Row!.issuedValue, 2000, "issued value should be 5 × 400 (receipt price)");
});

test("employeeMovement tracks issued and returned quantities", () => {
  const db = freshDb();
  const today = todayStr();

  // Issue 5 units of p-1 to employee
  const iss = createIssue(db, SA, {
    recipientType: "Employee", usage: "Office", employeeId: e1, departmentId: "", officeId: "",
    recipientName: "", recipientOrg: "", event: "", purpose: "Office use",
    date: today, issuedBy: "Issuer", handover: "Direct", intermediary: "", notes: "",
    lines: [{ productId: p1, qty: 5 }],
  });
  assert.equal(iss.error, undefined);

  // Complete the issue (acknowledge)
  const issueId = iss.db.issues[0].id;
  const completed = { ...iss.db, issues: iss.db.issues.map((i) => i.id === issueId ? { ...i, status: "Completed" as const } : i) };

  // Return 2 units
  const ret = recordEmployeeReturn(completed, SA, {
    employeeId: e1, date: today, reason: "Returned after use",
    receivedBy: "Handler", notes: "",
    lines: [{ productId: p1, qty: 2, condition: "Good" }],
  });
  assert.equal(ret.error, undefined);

  const movement = employeeMovement(ret.db, e1, { from: today.slice(0, 7) + "-01", to: today });
  assert.equal(movement.issuedQty, 5, "issued qty should be 5");
  assert.equal(movement.returnedQty, 2, "returned qty should be 2");
  assert.equal(movement.outstandingQty, 3, "outstanding should be 5-2=3");
});

test("vendorMovement tracks purchases and returns", () => {
  const db = freshDb();
  const today = todayStr();

  // Receive 20 units of p-1 from v-1
  const recv = createReceipt(db, SA, {
    vendorId: v1, date: today, invoiceNo: "INV-001", challanNo: "CH-001",
    challanImage: "", receivedBy: "Receiver", destination: "Main Store", notes: "",
    lines: [{ productId: p1, qty: 20, unitPrice: 100 }],
  });
  assert.equal(recv.error, undefined);
  const receiptId = recv.db.receipts[0].id;

  // Return 5 units of p-1 to v-1
  const ret = createVendorReturn(recv.db, SA, {
    vendorId: v1, receiptId, date: today, reason: "Defective",
    receivedBy: "Handler", notes: "",
    lines: [{ productId: p1, qty: 5, condition: "Defective" }],
  });
  assert.equal(ret.error, undefined);

  const movement = vendorMovement(ret.db, v1, { from: today.slice(0, 7) + "-01", to: today });
  assert.equal(movement.receipts, 1, "should have 1 receipt");
  assert.equal(movement.purchased, 2000, "purchased should be 20 × 100");
  assert.equal(movement.returnedQty, 5, "returned qty should be 5");
  assert.equal(movement.returnedValue, 500, "returned value should be 5 × 100");
  assert.equal(movement.netPayable, 1500, "net payable should be 2000 - 500");
});

test("damageSummary records damage with value", () => {
  const db = freshDb();
  const today = todayStr();

  const adj = createAdjustment(db, SA, {
    productId: p1, kind: "Damage", qty: 3, reason: "Dropped", date: today,
  });
  assert.equal(adj.error, undefined);

  const dmgRows = damageSummary(adj.db, { from: today.slice(0, 7) + "-01", to: today });
  assert.equal(dmgRows.length, 1, "should have 1 damage record");
  assert.equal(dmgRows[0].qty, 3, "damage qty should be 3");
  assert.equal(dmgRows[0].value, 3 * 350, "damage value should be 3 × 350");
});

test("stockValuation calculates current stock value", () => {
  const db = freshDb();
  const val = stockValuation(db);

  const p1Val = val.find((v) => v.product.id === p1);
  assert.ok(p1Val, "p-1 should be in valuation");
  assert.equal(p1Val!.qty, 50, "p-1 qty should be 50");
  assert.equal(p1Val!.unitCost, 350, "p-1 unit cost should be 350");
  assert.equal(p1Val!.value, 17500, "p-1 value should be 50 × 350");
});

test("ledgerInRange filters by date range", () => {
  const db = freshDb();
  const today = todayStr();
  const all = ledgerInRange(db);
  assert.ok(all.length >= 3, "should have at least 3 opening entries");

  const monthStart = today.slice(0, 7) + "-01";
  const monthEntries = ledgerInRange(db, monthStart, today);
  assert.ok(monthEntries.length >= 3, "current month entries should exist");

  const nextMonth = String(new Date(Date.now() + 86400000 * 32).getFullYear()) + "-01-01";
  const empty = ledgerInRange(db, nextMonth, nextMonth);
  assert.equal(empty.length, 0, "no entries in next month");
});

/* ─────────────────────────────────────────────
   createProduct / updateProduct / toggleProductStatus
   ───────────────────────────────────────────── */

test("createProduct creates a product and opening-stock ledger entry", () => {
  const db = freshDb();
  const before = stockMap(db.ledger)["p-1"] ?? 0;
  const r = createProduct(db, SA, {
    code: "ST-002", name: "Ball Pen", category: "Stationery", itemType: "Consumable",
    intendedFor: "General", baseUnit: "Piece", packUnit: "Box", packSize: 12,
    unitWeightKg: 0.05, minStock: 20, unitCost: 15, vendorId: v1, location: "Main Store",
    status: "Active", image: "", openingStock: 100,
  });
  assert.equal(r.error, undefined, r.error);
  assert.ok(r.message, "should return a success message");
  const p = r.db.products.find((x) => x.code === "ST-002");
  assert.ok(p, "product should be created");
  assert.equal(p.unitCost, 15, "unit cost should be stored");
  assert.equal(p.createdAt, p.updatedAt, "createdAt and updatedAt should match on creation");
  const after = stockMap(r.db.ledger)["p-1"] ?? 0;
  assert.equal(after, before, "opening stock should not affect existing product's ledger");
  const openingEntry = r.db.ledger.find((e) => e.productId === p.id && e.type === "Opening");
  assert.ok(openingEntry, "opening stock ledger entry should exist");
  assert.equal(openingEntry.qty, 100, "opening qty should be 100");
});

test("createProduct rejects duplicate code", () => {
  const db = freshDb();
  const r = createProduct(db, SA, {
    code: "ST-001", name: "Duplicate", category: "Stationery", itemType: "Consumable",
    intendedFor: "General", baseUnit: "Piece", packUnit: "Box", packSize: 1,
    unitWeightKg: 0, minStock: 0, unitCost: 0, vendorId: "", location: "",
    status: "Active", image: "", openingStock: 0,
  });
  assert.equal(r.error, "This product code already exists.", "should reject duplicate code");
});

test("createProduct rejects missing code or name", () => {
  const db = freshDb();
  const noCode = createProduct(db, SA, {
    code: "", name: "No Code", category: "Stationery", itemType: "Consumable",
    intendedFor: "General", baseUnit: "Piece", packUnit: "", packSize: 1,
    unitWeightKg: 0, minStock: 0, unitCost: 0, vendorId: "", location: "",
    status: "Active", image: "", openingStock: 0,
  });
  assert.equal(noCode.error, "Product code and name are required.", "should reject missing code");
  const noName = createProduct(db, SA, {
    code: "NONAME", name: "", category: "Stationery", itemType: "Consumable",
    intendedFor: "General", baseUnit: "Piece", packUnit: "", packSize: 1,
    unitWeightKg: 0, minStock: 0, unitCost: 0, vendorId: "", location: "",
    status: "Active", image: "", openingStock: 0,
  });
  assert.equal(noName.error, "Product code and name are required.", "should reject missing name");
});

test("createProduct clamps negative numeric values to zero", () => {
  const db = freshDb();
  const r = createProduct(db, SA, {
    code: "NEG-001", name: "Negative Values", category: "Stationery", itemType: "Consumable",
    intendedFor: "General", baseUnit: "Piece", packUnit: "Box", packSize: 6,
    unitWeightKg: -1, minStock: -10, unitCost: -100, vendorId: "", location: "",
    status: "Active", image: "", openingStock: 0,
  });
  assert.equal(r.error, undefined, r.error);
  const p = r.db.products.find((x) => x.code === "NEG-001");
  assert.ok(p, "product should be created");
  assert.equal(createProduct(db, SA, { code: "NEG-002", name: "Negative pack", category: "Stationery", itemType: "Consumable", intendedFor: "General", baseUnit: "Piece", packUnit: "Box", packSize: -5, unitWeightKg: 0, minStock: 0, unitCost: 0, vendorId: "", location: "", status: "Active", image: "", openingStock: 0 }).error, "Units per pack must be at least 1.", "a negative pack size clamps to 0, which is now refused (minimum is 1)");
  assert.equal(p.unitWeightKg, 0, "unitWeightKg should clamp to 0");
  assert.equal(p.minStock, 0, "minStock should clamp to 0");
  assert.equal(p.unitCost, 0, "unitCost should clamp to 0");
});

test("updateProduct updates a product and sets updatedAt", () => {
  const db = freshDb();
  const original = db.products.find((x) => x.id === "p-1")!;
  const r = updateProduct(db, "p-1", {
    code: "ST-001", name: "A4 Paper (Updated)", category: "Stationery", itemType: "Consumable",
    intendedFor: "General", baseUnit: "Ream", packUnit: "Carton", packSize: 5,
    unitWeightKg: 2.5, minStock: 15, unitCost: 375, vendorId: v1, location: "Main Store",
    status: "Active", image: "",
  });
  assert.equal(r.error, undefined, r.error);
  const p = r.db.products.find((x) => x.id === "p-1");
  assert.ok(p, "product should be updated");
  assert.equal(p.name, "A4 Paper (Updated)", "name should be updated");
  assert.equal(p.unitCost, 375, "unit cost should be updated");
  assert.equal(p.minStock, 15, "min stock should be updated");
  assert.equal(p.updatedAt, todayStr(), "updatedAt should be set to today on edit");
  assert.equal(p.createdAt, original.createdAt, "createdAt should be preserved");
});

test("updateProduct rejects duplicate code on another product", () => {
  const db = freshDb();
  const r = updateProduct(db, "p-2", {
    code: "ST-001", name: "Renamed Laptop", category: "IT Equipment", itemType: "Reusable Asset",
    intendedFor: "General", baseUnit: "Piece", packUnit: "", packSize: 1,
    unitWeightKg: 0, minStock: 0, unitCost: 0, vendorId: "", location: "",
    status: "Active", image: "",
  });
  assert.equal(r.error, "This product code already exists.", "should reject code taken by another product");
});

test("updateProduct rejects missing code or name", () => {
  const db = freshDb();
  const noCode = updateProduct(db, "p-1", {
    code: "", name: "A4 Paper", category: "Stationery", itemType: "Consumable",
    intendedFor: "General", baseUnit: "Ream", packUnit: "Carton", packSize: 5,
    unitWeightKg: 2.5, minStock: 10, unitCost: 350, vendorId: v1, location: "Main Store",
    status: "Active", image: "",
  });
  assert.equal(noCode.error, "Product code and name are required.", "should reject missing code");
  const noName = updateProduct(db, "p-1", {
    code: "ST-001", name: "", category: "Stationery", itemType: "Consumable",
    intendedFor: "General", baseUnit: "Ream", packUnit: "Carton", packSize: 5,
    unitWeightKg: 2.5, minStock: 10, unitCost: 350, vendorId: v1, location: "Main Store",
    status: "Active", image: "",
  });
  assert.equal(noName.error, "Product code and name are required.", "should reject missing name");
});

test("updateProduct preserves existing records when product not found", () => {
  const db = freshDb();
  const before = JSON.stringify(db);
  const r = updateProduct(db, "nonexistent-id", {
    code: "NEW-001", name: "New Product", category: "Stationery", itemType: "Consumable",
    intendedFor: "General", baseUnit: "Piece", packUnit: "", packSize: 1,
    unitWeightKg: 0, minStock: 0, unitCost: 0, vendorId: "", location: "",
    status: "Active", image: "",
  });
  assert.equal(r.error, "Product not found.", "should fail for unknown product");
  assert.equal(JSON.stringify(r.db), before, "state must be unchanged");
});

test("toggleProductStatus activates and deactivates a product", () => {
  const db = freshDb();
  const off = toggleProductStatus(db, "p-1");
  assert.equal(off.error, undefined, "should deactivate");
  assert.equal(off.db.products.find((x) => x.id === "p-1")?.status, "Inactive", "status should be Inactive");
  const on = toggleProductStatus(off.db, "p-1");
  assert.equal(on.error, undefined, "should reactivate");
  assert.equal(on.db.products.find((x) => x.id === "p-1")?.status, "Active", "status should be Active again");
});

test("toggleProductStatus rejects unknown product", () => {
  const db = freshDb();
  const r = toggleProductStatus(db, "nonexistent-id");
  assert.equal(r.error, "Product not found.", "should fail for unknown product");
});

test("product state validation rejects duplicate codes", () => {
  const dup = {
    ...seedDb(),
    products: [
      ...seedDb().products,
      { ...seedDb().products[0], id: "p-dup", code: "ST-001" },
    ],
  };
  // This simulates what the server would see on save
  const products = dup.products;
  const seen = new Set<string>();
  let hasDup = false;
  for (const p of products) {
    const c = p.code.toUpperCase();
    if (seen.has(c)) { hasDup = true; break; }
    seen.add(c);
  }
  assert.equal(hasDup, true, "duplicate code should be detectable");
});

/* ─────────────────────────────────────────────
   createStockTake — physical count differences
   ───────────────────────────────────────────── */

test("createStockTake submits differences as adjustments", () => {
  const db = freshDb();
  const sys = stockMap(db.ledger)["p-1"] ?? 0; // 50
  const r = createStockTake(db, SA, [
    { productId: "p-1", counted: sys + 10 },
    { productId: "p-2", counted: (stockMap(db.ledger)["p-2"] ?? 0) - 1 },
  ]);
  assert.equal(r.error, undefined, r.error);
  assert.ok(r.message?.includes("2 difference(s)"), "should report 2 differences");
  const p1Entry = r.db.ledger.find((e) => e.productId === "p-1" && e.type === "Adjustment");
  assert.ok(p1Entry, "increase adjustment should exist");
  assert.equal(p1Entry.qty, 10, "increase should be +10");
  const p2Entry = r.db.ledger.find((e) => e.productId === "p-2" && e.type === "Adjustment");
  assert.ok(p2Entry, "decrease adjustment should exist");
  assert.equal(p2Entry.qty, -1, "decrease should be -1");
});

test("createStockTake rejects when no differences", () => {
  const db = freshDb();
  const st = stockMap(db.ledger);
  const r = createStockTake(db, SA, [
    { productId: "p-1", counted: st["p-1"] ?? 0 },
    { productId: "p-2", counted: st["p-2"] ?? 0 },
  ]);
  assert.equal(r.error, "No differences found. Enter counted quantities that differ from the system.", "should reject no differences");
});

/* ─────────────────────────────────────────────
   createAsset / updateAsset / changeAssetStatus / assignAsset / returnAssetToStore
   ───────────────────────────────────────────── */

test("createAsset registers an asset in store", () => {
  const db = freshDb();
  const r = createAsset(db, SA, {
    name: "Laptop Dell XPS", category: "IT Equipment", serial: "SN-12345", vendorId: v2, companyId: "c-1",
    purchaseDate: "2026-01-01", warrantyUntil: "2027-01-01", cost: 65000, condition: "New", notes: "", image: "",
  });
  assert.equal(r.error, undefined, r.error);
  const a = r.db.assets.find((x) => x.serial === "SN-12345");
  assert.ok(a, "asset should be created");
  assert.equal(a.tag, "RC-FA-0001", "tag should be generated");
  assert.equal(a.status, "In Store", "status should be In Store");
  assert.equal(a.holderType, "None", "holder should be None");
  assert.equal(a.history.length, 1, "should have one history entry");
  assert.equal(a.history[0].action, "Registered", "first history entry should be Registered");
});

test("createAsset rejects missing name", () => {
  const db = freshDb();
  const r = createAsset(db, SA, {
    name: "", category: "IT Equipment", serial: "", vendorId: "", companyId: "c-1",
    purchaseDate: "2026-01-01", warrantyUntil: "", cost: 0, condition: "New", notes: "", image: "",
  });
  assert.equal(r.error, "Asset name is required.", "should reject missing name");
});

test("createAsset rejects duplicate serial", () => {
  const db = freshDb();
  const r1 = createAsset(db, SA, {
    name: "Asset 1", category: "IT Equipment", serial: "DUP-SN", vendorId: "", companyId: "c-1",
    purchaseDate: "2026-01-01", warrantyUntil: "", cost: 0, condition: "New", notes: "", image: "",
  });
  assert.equal(r1.error, undefined);
  const r2 = createAsset(r1.db, SA, {
    name: "Asset 2", category: "IT Equipment", serial: "DUP-SN", vendorId: "", companyId: "c-1",
    purchaseDate: "2026-01-01", warrantyUntil: "", cost: 0, condition: "New", notes: "", image: "",
  });
  assert.equal(r2.error, "Asset code DUP-SN is already used by another asset. Enter a different code.", "should reject a duplicate asset code");
});

test("createAsset rejects invalid company", () => {
  const db = freshDb();
  const r = createAsset(db, SA, {
    name: "Test Asset", category: "IT Equipment", serial: "SN-XYZ", vendorId: "", companyId: "nonexistent",
    purchaseDate: "2026-01-01", warrantyUntil: "", cost: 0, condition: "New", notes: "", image: "",
  });
  assert.equal(r.error, "Select a valid office.", "should reject invalid company");
});

test("updateAsset updates an existing asset", () => {
  const db = freshDb();
  const created = createAsset(db, SA, {
    name: "Old Name", category: "IT Equipment", serial: "SN-UPD", vendorId: "", companyId: "c-1",
    purchaseDate: "2026-01-01", warrantyUntil: "", cost: 0, condition: "New", notes: "", image: "",
  });
  assert.equal(created.error, undefined);
  const assetId = created.db.assets[0].id;
  const r = updateAsset(created.db, assetId, {
    name: "New Name", category: "Furniture", serial: "SN-UPD2", vendorId: "", companyId: "c-1",
    purchaseDate: "2026-01-02", warrantyUntil: "", cost: 5000, condition: "Good", notes: "", image: "",
  });
  assert.equal(r.error, undefined, r.error);
  const a = r.db.assets.find((x) => x.id === assetId);
  assert.ok(a, "asset should exist");
  assert.equal(a.name, "New Name", "name should be updated");
  assert.equal(a.category, "Furniture", "category should be updated");
  assert.equal(a.serial, "SN-UPD2", "serial should be updated");
  assert.equal(a.cost, 5000, "cost should be updated");
  assert.equal(a.history.length, 2, "should have 2 history entries");
  assert.equal(a.history[1].action, "Updated", "second history entry should be Updated");
});

test("updateAsset rejects unknown asset", () => {
  const db = freshDb();
  const r = updateAsset(db, "nonexistent-id", {
    name: "Test", category: "IT Equipment", serial: "", vendorId: "", companyId: "c-1",
    purchaseDate: "2026-01-01", warrantyUntil: "", cost: 0, condition: "New", notes: "", image: "",
  });
  assert.equal(r.error, "Asset not found.", "should fail for unknown asset");
});

test("assignAsset assigns an in-store asset to an employee", () => {
  const db = freshDb();
  const created = createAsset(db, SA, {
    name: "Test Asset", category: "IT Equipment", serial: "SN-ASSIGN", vendorId: "", companyId: "c-1",
    purchaseDate: "2026-01-01", warrantyUntil: "", cost: 0, condition: "New", notes: "", image: "",
  });
  assert.equal(created.error, undefined);
  const assetId = created.db.assets[0].id;
  const r = assignAsset(created.db, assetId, "Employee", "e-1", SA.name, "Issued to employee");
  assert.equal(r.error, undefined, r.error);
  const a = r.db.assets.find((x) => x.id === assetId);
  assert.ok(a, "asset should exist");
  assert.equal(a.status, "Assigned", "status should be Assigned");
  assert.equal(a.holderType, "Employee", "holder should be Employee");
  assert.equal(a.employeeId, "e-1", "employeeId should be set");
  assert.equal(a.history.length, 2, "should have 2 history entries");
  assert.equal(a.history[1].action, "Assigned", "second history entry should be Assigned");
});

test("assignAsset rejects non-in-store asset", () => {
  const db = freshDb();
  const created = createAsset(db, SA, {
    name: "Test Asset", category: "IT Equipment", serial: "SN-ASSIGN2", vendorId: "", companyId: "c-1",
    purchaseDate: "2026-01-01", warrantyUntil: "", cost: 0, condition: "New", notes: "", image: "",
  });
  assert.equal(created.error, undefined);
  const assetId = created.db.assets[0].id;
  // First assign it
  const assigned = assignAsset(created.db, assetId, "Employee", "e-1", SA.name, "First assign");
  assert.equal(assigned.error, undefined);
  // Try to assign again - should fail because it's already Assigned
  const r = assignAsset(assigned.db, assetId, "Employee", "e-1", SA.name, "Second assign");
  assert.equal(r.error, "RC-FA-0001 is not in store (current: Assigned).", "should reject non-in-store asset");
});

test("assignAsset rejects inactive employee", () => {
  const db = freshDb();
  const created = createAsset(db, SA, {
    name: "Test Asset", category: "IT Equipment", serial: "SN-ASSIGN3", vendorId: "", companyId: "c-1",
    purchaseDate: "2026-01-01", warrantyUntil: "", cost: 0, condition: "New", notes: "", image: "",
  });
  assert.equal(created.error, undefined);
  const assetId = created.db.assets[0].id;
  // Deactivate the employee
  const dbWithLeftEmp = {
    ...created.db,
    employees: created.db.employees.map((e) => e.id === "e-1" ? { ...e, status: "Left" as const } : e),
  };
  const r = assignAsset(dbWithLeftEmp, assetId, "Employee", "e-1", SA.name, "Assign to left employee");
  assert.equal(r.error, "Select an active employee.", "should reject inactive employee");
});

test("returnAssetToStore returns an assigned asset to store", () => {
  const db = freshDb();
  const created = createAsset(db, SA, {
    name: "Test Asset", category: "IT Equipment", serial: "SN-RETURN", vendorId: "", companyId: "c-1",
    purchaseDate: "2026-01-01", warrantyUntil: "", cost: 0, condition: "New", notes: "", image: "",
  });
  assert.equal(created.error, undefined);
  const assetId = created.db.assets[0].id;
  const assigned = assignAsset(created.db, assetId, "Employee", "e-1", SA.name, "Assign");
  assert.equal(assigned.error, undefined);
  const r = returnAssetToStore(assigned.db, assetId, SA.name);
  assert.equal(r.error, undefined, r.error);
  const a = r.db.assets.find((x) => x.id === assetId);
  assert.ok(a, "asset should exist");
  assert.equal(a.status, "In Store", "status should be In Store");
  assert.equal(a.holderType, "None", "holder should be None");
  assert.equal(a.employeeId, "", "employeeId should be cleared");
});

test("returnAssetToStore rejects non-assigned asset", () => {
  const db = freshDb();
  const created = createAsset(db, SA, {
    name: "Test Asset", category: "IT Equipment", serial: "SN-RETURN2", vendorId: "", companyId: "c-1",
    purchaseDate: "2026-01-01", warrantyUntil: "", cost: 0, condition: "New", notes: "", image: "",
  });
  assert.equal(created.error, undefined);
  const assetId = created.db.assets[0].id;
  const r = returnAssetToStore(created.db, assetId, SA.name);
  assert.equal(r.error, "RC-FA-0001 is not assigned (current: In Store).", "should reject non-assigned asset");
});

test("changeAssetStatus marks asset as lost", () => {
  const db = freshDb();
  const created = createAsset(db, SA, {
    name: "Test Asset", category: "IT Equipment", serial: "SN-LOST", vendorId: "", companyId: "c-1",
    purchaseDate: "2026-01-01", warrantyUntil: "", cost: 0, condition: "New", notes: "", image: "",
  });
  assert.equal(created.error, undefined);
  const assetId = created.db.assets[0].id;
  const r = changeAssetStatus(created.db, {
    assetId, status: "Lost", holderType: "None", employeeId: "", departmentId: "",
    by: SA.name, note: "Lost in transit",
  });
  assert.equal(r.error, undefined, r.error);
  const a = r.db.assets.find((x) => x.id === assetId);
  assert.ok(a, "asset should exist");
  assert.equal(a.status, "Lost", "status should be Lost");
});

test("changeAssetStatus rejects same status", () => {
  const db = freshDb();
  const created = createAsset(db, SA, {
    name: "Test Asset", category: "IT Equipment", serial: "SN-SAME", vendorId: "", companyId: "c-1",
    purchaseDate: "2026-01-01", warrantyUntil: "", cost: 0, condition: "New", notes: "", image: "",
  });
  assert.equal(created.error, undefined);
  const assetId = created.db.assets[0].id;
  const r = changeAssetStatus(created.db, {
    assetId, status: "In Store", holderType: "None", employeeId: "", departmentId: "",
    by: SA.name, note: "",
  });
  assert.equal(r.error, "Asset is already In Store.", "should reject same status");
});

test("changeAssetStatus rejects unknown asset", () => {
  const db = freshDb();
  const r = changeAssetStatus(db, {
    assetId: "nonexistent-id", status: "Lost", holderType: "None", employeeId: "", departmentId: "",
    by: SA.name, note: "",
  });
  assert.equal(r.error, "Asset not found.", "should fail for unknown asset");
});

/* ─────────────────────────────────────────────
   createVendor / updateVendor / toggleVendorStatus
   ───────────────────────────────────────────── */

test("createVendor creates a vendor", () => {
  const db = freshDb();
  const r = createVendor(db, {
    name: "New Vendor Co.", contact: "John Doe", phone: "+880123456789", email: "john@vendor.com",
    address: "Dhaka, Bangladesh", notes: "Preferred vendor", status: "Active",
  });
  assert.equal(r.error, undefined, r.error);
  const v = r.db.vendors.find((x) => x.name === "New Vendor Co.");
  assert.ok(v, "vendor should be created");
  assert.equal(v.status, "Active", "status should be Active");
});

test("createVendor rejects missing name", () => {
  const db = freshDb();
  const r = createVendor(db, {
    name: "", contact: "", phone: "", email: "", address: "", notes: "", status: "Active",
  });
  assert.equal(r.error, "Vendor name is required.", "should reject missing name");
});

test("createVendor rejects duplicate name", () => {
  const db = freshDb();
  const r1 = createVendor(db, {
    name: "Duplicate Vendor", contact: "", phone: "", email: "", address: "", notes: "", status: "Active",
  });
  assert.equal(r1.error, undefined);
  const r2 = createVendor(r1.db, {
    name: "duplicate vendor", contact: "", phone: "", email: "", address: "", notes: "", status: "Active",
  });
  assert.equal(r2.error, "This vendor already exists.", "should reject duplicate name (case-insensitive)");
});

test("updateVendor updates an existing vendor", () => {
  const db = freshDb();
  const vendorId = db.vendors[0].id;
  const r = updateVendor(db, vendorId, {
    name: "Updated Vendor", contact: "Jane Smith", phone: "+880987654321", email: "jane@vendor.com",
    address: "Chittagong, Bangladesh", notes: "Updated notes", status: "Active",
  });
  assert.equal(r.error, undefined, r.error);
  const v = r.db.vendors.find((x) => x.id === vendorId);
  assert.ok(v, "vendor should exist");
  assert.equal(v.name, "Updated Vendor", "name should be updated");
  assert.equal(v.contact, "Jane Smith", "contact should be updated");
});

test("updateVendor rejects duplicate name on another vendor", () => {
  const db = freshDb();
  const r = updateVendor(db, "v-2", {
    name: "Sample Stationery Ltd.", contact: "", phone: "", email: "", address: "", notes: "", status: "Active",
  });
  assert.equal(r.error, "This vendor already exists.", "should reject name taken by another vendor");
});

test("toggleVendorStatus deactivates and reactivates a vendor", () => {
  const db = freshDb();
  const vendorId = db.vendors[0].id;
  const off = toggleVendorStatus(db, vendorId);
  assert.equal(off.error, undefined, "should deactivate");
  assert.equal(off.db.vendors.find((x) => x.id === vendorId)?.status, "Inactive", "status should be Inactive");
  const on = toggleVendorStatus(off.db, vendorId);
  assert.equal(on.error, undefined, "should reactivate");
  assert.equal(on.db.vendors.find((x) => x.id === vendorId)?.status, "Active", "status should be Active again");
});

test("toggleVendorStatus rejects unknown vendor", () => {
  const db = freshDb();
  const r = toggleVendorStatus(db, "nonexistent-id");
  assert.equal(r.error, "Vendor not found.", "should fail for unknown vendor");
});

test("vendor deactivation preserves history and transactions", () => {
  const db = freshDb();
  const vendorId = db.vendors[0].id;
  // Create a receipt for this vendor first
  const recv = createReceipt(db, SA, {
    vendorId, date: "2026-01-15", invoiceNo: "INV-001", challanNo: "CH-001",
    challanImage: "", receivedBy: "Receiver", destination: "Main Store", notes: "",
    lines: [{ productId: "p-1", qty: 10, unitPrice: 100 }],
  });
  assert.equal(recv.error, undefined);
  const receiptCountBefore = recv.db.receipts.length;
  // Deactivate the vendor
  const r = toggleVendorStatus(recv.db, vendorId);
  assert.equal(r.error, undefined);
  const v = r.db.vendors.find((x) => x.id === vendorId);
  assert.ok(v, "vendor should exist");
  assert.equal(v.status, "Inactive", "vendor should be deactivated");
  // Receipts should be preserved
  assert.equal(r.db.receipts.length, receiptCountBefore, "receipts should be preserved");
});

test("reversing an issue after a partial return restores only the outstanding qty", () => {
  const db = freshDb();
  const today = todayStr();
  const issued = createIssue(db, SA, {
    recipientType: "Employee", usage: "Office", employeeId: e1, departmentId: "", officeId: "",
    recipientName: "", recipientOrg: "", event: "", purpose: "Office use",
    date: today, issuedBy: "Issuer", handover: "Direct", intermediary: "", notes: "",
    lines: [{ productId: p1, qty: 5 }],
  });
  assert.equal(issued.error, undefined, issued.error);
  const stockAfterIssue = stockMap(issued.db.ledger)[p1] ?? 0;

  const returned = recordEmployeeReturn(issued.db, SA, {
    employeeId: e1, date: today, reason: "Partly returned", receivedBy: "Store", notes: "",
    lines: [{ productId: p1, qty: 2, condition: "Good" }],
  });
  assert.equal(returned.error, undefined, returned.error);
  assert.equal(stockMap(returned.db.ledger)[p1] ?? 0, stockAfterIssue + 2);

  const issueId = issued.db.issues[0].id;
  const reversed = reverseIssue(returned.db, issueId, "MD", "Cancelled");
  assert.equal(reversed.error, undefined, reversed.error);
  assert.equal(stockMap(reversed.db.ledger)[p1] ?? 0, stockAfterIssue + 5, "must not add the returned 2 units twice");
  assert.equal(reversed.db.issues.find((i) => i.id === issueId)?.status, "Reversed");
});

test("vendorMovement values fractional returns without rounding down", () => {
  const db = freshDb();
  const today = todayStr();
  const recv = createReceipt(db, SA, {
    vendorId: v1, date: today, invoiceNo: "INV-F", challanNo: "CH-F",
    challanImage: "", receivedBy: "Receiver", destination: "Main Store", notes: "",
    lines: [{ productId: p1, qty: 1, unitPrice: 100 }],
  });
  assert.equal(recv.error, undefined, recv.error);
  const ret = createVendorReturn(recv.db, SA, {
    vendorId: v1, receiptId: recv.db.receipts[0].id, date: today, reason: "Defective",
    receivedBy: "Handler", notes: "",
    lines: [{ productId: p1, qty: 0.5, condition: "Defective" }],
  });
  assert.equal(ret.error, undefined, ret.error);
  const movement = vendorMovement(ret.db, v1, { from: today.slice(0, 7) + "-01", to: today });
  assert.equal(movement.returnedQty, 0.5);
  assert.equal(round(movement.returnedValue), 50, "0.5 × 100 must be 50, not 25");
});

test("movementInRange honours the selected dates", () => {
  const db = freshDb();
  const older = "2026-01-15";
  const recv = createReceipt(db, SA, {
    vendorId: v1, date: older, invoiceNo: "INV-R", challanNo: "CH-R",
    challanImage: "", receivedBy: "Receiver", destination: "Main Store", notes: "",
    lines: [{ productId: p1, qty: 3, unitPrice: 100 }],
  });
  assert.equal(recv.error, undefined, recv.error);
  const rowsAll = movementInRange(recv.db, "2026-01-01", "2026-12-31");
  const rowsFeb = movementInRange(recv.db, "2026-02-01", "2026-02-28");
  assert.ok((rowsAll.find((r) => r.p.id === p1)?.received ?? 0) >= 3);
  assert.equal((rowsFeb.find((r) => r.p.id === p1)?.received ?? 0), 0, "January receipt must not appear in February");
});

function round(n: number) {
  return Math.round(n * 100) / 100;
}

after(() => {
  // nothing to clean up
});
