import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeDb, seedDb, stockMap, employeePossession, createReceipt, createIssue, createVendorReturn,
  createAdjustment, recordEmployeeReturn, createStockTake, createProduct, type Db, type Employee,
} from "../lib/inventory-ops.ts";

/* Business-rule edge cases for inventory transactions (pure state ops,
 * isolated fixtures — never touching real DB or disk). */

const base = normalizeDb(seedDb());
assert.ok(base, "seedDb must normalize");
const user = base!.users[0];

function fresh(): Db {
  return normalizeDb(seedDb())!;
}
const st = (d: Db) => stockMap(d.ledger);
const stockOf = (d: Db, code: string) => st(d)[d.products.find((p) => p.code === code)!.id] ?? 0;

function issueForm(d: Db, over: { lines?: { productId: string; qty: number }[] } = {}) {
  const productId = d.products.find((x) => x.code === "ST-001")!.id;
  return {
    recipientType: "Client" as const, usage: "Office" as const, employeeId: "", departmentId: "", officeId: "",
    recipientName: "Edge Client", recipientOrg: "", event: "", purpose: "edge", date: "2026-11-21",
    issuedBy: "Edge Admin", handover: "Direct" as const, intermediary: "", notes: "",
    lines: over.lines ?? [{ productId, qty: 10 }],
  };
}



/* ---------------- quantities ---------------- */

test("createIssue rejects zero, negative, NaN and non-numeric quantities", () => {
  for (const qty of [0, -3, NaN, Infinity, "abc" as unknown as number]) {
    const d = fresh();
    const r = createIssue(d, user, issueForm(d, { lines: [{ productId: d.products[0].id, qty }] }));
    assert.ok(r.error, `qty=${String(qty)} must be rejected`);
    assert.equal(r.db.issues.length, 0, "rejected issue must not create a record");
  }
});

test("createIssue rejects unknown product and duplicate lines", () => {
  const d = fresh();
  const p = d.products[0].id;
  assert.ok(createIssue(d, user, issueForm(d, { lines: [{ productId: "p-nope", qty: 1 }] })).error);
  const r = createIssue(d, user, issueForm(d, { lines: [{ productId: p, qty: 1 }, { productId: p, qty: 2 }] }));
  assert.ok(r.error);
  assert.match(r.error ?? "", /only once/);
});

test("sequential duplicate issues cannot over-issue", () => {
  const d = fresh();
  const ok1 = createIssue(d, user, issueForm(d, { lines: [{ productId: d.products[0].id, qty: 40 }] }));
  assert.ok(!ok1.error, ok1.error);
  assert.equal(stockOf(ok1.db, "ST-001"), 10);
  const over = createIssue(ok1.db, user, issueForm(ok1.db, { lines: [{ productId: ok1.db.products[0].id, qty: 11 }] }));
  assert.ok(over.error, "issue beyond remaining stock must fail");
  assert.equal(stockOf(over.db, "ST-001"), 10, "failed issue must not change stock");
});

/* ---------------- vendor returns ---------------- */

test("createVendorReturn rejects returns beyond the eligible receipt qty", () => {
  const d = fresh();
  const productId = d.products[0].id;
  const rc = createReceipt(d, user, {
    vendorId: "v-1", date: "2026-11-21", invoiceNo: "INV-E1", challanNo: "CH-E1",
    receivedBy: "Edge Receiver", destination: "Main Store", notes: "", challanImage: "",
    lines: [{ productId, qty: 10, unitPrice: 350 }],
  });
  assert.ok(!rc.error, rc.error);
  const receiptId = rc.db.receipts[0].id;
  const over = createVendorReturn(rc.db, user, {
    vendorId: "v-1", receiptId, date: "2026-11-21", reason: "over return", receivedBy: "Edge", notes: "",
    lines: [{ productId, qty: 8, condition: "Damaged" }, { productId, qty: 3, condition: "Damaged" }],
  });
  assert.ok(over.error, "8 + 3 must exceed the eligible 10");
});

/* ---------------- employee returns ---------------- */

test("recordEmployeeReturn exceeds possession correctly rejected", () => {
  const d = fresh();
  const emp: Employee = {
    id: "e-edge", empId: "EMP-EDGE", name: "Edge Employee", companyId: "c-1", departmentId: "d-1",
    designation: "Tester", joiningDate: "2026-11-21", phone: "", email: "", photo: "", status: "Active",
    leftDate: "", clearanceNote: "", transfers: [],
  };
  d.employees.push(emp);
  const productId = d.products[0].id;
  const iss = createIssue(d, user, {
    recipientType: "Employee", usage: "Office", employeeId: emp.id, departmentId: "", officeId: "",
    recipientName: "", recipientOrg: "", event: "", purpose: "edge", date: "2026-11-21",
    issuedBy: "Edge Admin", handover: "Direct", intermediary: "", notes: "", lines: [{ productId, qty: 5 }],
  });
  assert.ok(!iss.error, iss.error);

  // Within possession: ok.
  const rt1 = recordEmployeeReturn(iss.db, user, {
    employeeId: emp.id, date: "2026-11-21", reason: "edges", receivedBy: "Edge", notes: "",
    lines: [{ productId, qty: 3, condition: "Good" }],
  });
  assert.ok(!rt1.error, rt1.error);
  assert.equal(rt1.db.returns.length, 1);
  assert.equal(employeePossession(rt1.db, emp.id).filter((r) => r.line.productId === productId).reduce((s, r) => s + r.open, 0), 2, "possession open = 5 - 3");

  // Beyond possession: rejected, nothing mutates.
  const rt2 = recordEmployeeReturn(rt1.db, user, {
    employeeId: emp.id, date: "2026-11-21", reason: "edge", receivedBy: "Edge", notes: "",
    lines: [{ productId, qty: 6, condition: "Good" }],
  });
  assert.ok(rt2.error, "return beyond possession must fail");
  assert.equal(rt2.db.returns.length, 1, "no new return on failure");
});

/* ---------------- adjustments ---------------- */

test("createAdjustment enforces positive qty and stock caps", () => {
  const d = fresh();
  const productId = d.products[0].id;
  assert.ok(createAdjustment(d, user, { productId, kind: "Increase", qty: 0, reason: "zero", date: "2026-11-21" }).error);
  assert.ok(createAdjustment(d, user, { productId, kind: "Increase", qty: -5, reason: "neg", date: "2026-11-21" }).error);
  assert.ok(createAdjustment(d, user, { productId, kind: "Decrease", qty: 999, reason: "over", date: "2026-11-21" }).error);
  const bad = createAdjustment(d, user, { productId, kind: "Decrease", qty: 51, reason: "over", date: "2026-11-21" });
  assert.ok(bad.error, "decrease above stock must fail");

  const okInc = createAdjustment(d, user, { productId, kind: "Increase", qty: 10, reason: "real", date: "2026-11-21" });
  assert.ok(!okInc.error, okInc.error);
  assert.equal(stockOf(okInc.db, "ST-001"), 60);
  const okDec = createAdjustment(okInc.db, user, { productId, kind: "Decrease", qty: 10, reason: "real", date: "2026-11-21" });
  assert.ok(!okDec.error, okDec.error);
  assert.equal(stockOf(okDec.db, "ST-001"), 50);
});

test("createStockTake rejects no-diff submissions", () => {
  const d = fresh();
  const p = d.products[0];
  assert.ok(createStockTake(d, user, [{ productId: p.id, counted: stockOf(d, p.code) }]).error);
});

test("createStockTake submits adjustments for real differences", () => {
  const d = fresh();
  const p = d.products[0];
  const r = createStockTake(d, user, [{ productId: p.id, counted: stockOf(d, p.code) + 5 }]);
  assert.ok(!r.error, r.error);
  assert.equal(stockOf(r.db, p.code), stockOf(d, p.code) + 5);
});

/* ---------------- product CRUD ---------------- */

test("createProduct rejects duplicate code", () => {
  const d = fresh();
  const r = createProduct(d, user, {
    code: "st-001", name: "Dup", category: "Stationery", itemType: "Consumable", intendedFor: "General",
    baseUnit: "Piece", packUnit: "Piece", packSize: 1, unitWeightKg: 0, minStock: 0, unitCost: 10,
    vendorId: "v-1", location: "Main Store", status: "Active", image: "", openingStock: 5,
  });
  assert.ok(r.error, "case-insensitive duplicate must fail");
  assert.match(r.error ?? "", /already exists/);
});
