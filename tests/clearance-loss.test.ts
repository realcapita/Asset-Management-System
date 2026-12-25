import { test } from "node:test";
import assert from "node:assert/strict";
import { clearEmployeeLiability, seedDb, type Db, type Issue } from "../lib/inventory-ops.ts";

const EMP = "e-1";
const OTHER_EMP = "e-2";

function fixture(): Db {
  const db = JSON.parse(JSON.stringify(seedDb())) as Db;
  const otherEmployee = { ...db.employees[0], id: OTHER_EMP, empId: "EMP-002", name: "Other Employee" };
  db.employees.push(otherEmployee);

  const targetIssue: Issue = {
    id: "is-clear", no: "ISS-CLEAR", date: "2026-01-10", recipientType: "Employee", usage: "Office",
    employeeId: EMP, departmentId: "", recipientName: "Demo Employee", recipientOrg: "", event: "", purpose: "Office use",
    lines: [
      { productId: "p-1", qty: 10, unitCost: 350, returnedQty: 2, lostQty: 1 },
      { productId: "p-3", qty: 4, unitCost: 180, returnedQty: 4, lostQty: 0 },
    ],
    issuedBy: "Issuer", handover: "Direct", intermediary: "", notes: "", status: "Completed", pin: "",
    ackAt: "", ackBy: "Demo Employee", createdBy: "Issuer",
  };
  const otherIssue: Issue = {
    ...targetIssue, id: "is-other", no: "ISS-OTHER", employeeId: OTHER_EMP,
    lines: [{ productId: "p-1", qty: 3, unitCost: 350, returnedQty: 0, lostQty: 0 }],
  };
  const pendingIssue: Issue = {
    ...targetIssue, id: "is-pending", no: "ISS-PENDING", status: "Pending Approval",
    lines: [{ productId: "p-1", qty: 5, unitCost: 350, returnedQty: 0, lostQty: 0 }],
  };
  db.issues = [targetIssue, otherIssue, pendingIssue];

  db.assets = [
    {
      id: "as-1", tag: "AST-1", name: "Office Laptop", category: "IT Equipment", serial: "SN-1", vendorId: "v-2", companyId: "c-1",
      purchaseDate: "2026-01-01", warrantyUntil: "", cost: 65000, condition: "Good", status: "Assigned",
      holderType: "Employee", employeeId: EMP, departmentId: "d-1", image: "", notes: "",
      history: [{ date: "2026-01-01", action: "Registered", by: "Admin", note: "", employeeId: "" }],
    },
    {
      id: "as-2", tag: "AST-2", name: "Second Laptop", category: "IT Equipment", serial: "SN-2", vendorId: "v-2", companyId: "c-1",
      purchaseDate: "2026-01-01", warrantyUntil: "", cost: 65000, condition: "Good", status: "Assigned",
      holderType: "Employee", employeeId: OTHER_EMP, departmentId: "d-1", image: "", notes: "",
      history: [{ date: "2026-01-01", action: "Assigned", by: "Admin", note: "", employeeId: OTHER_EMP }],
    },
  ];
  db.damages = [{
    id: "dm-baseline", date: "2025-12-01", productId: "p-3", qty: 1, kind: "Damage", source: "Stock",
    employeeId: "", reference: "ADJ-OLD", reason: "Existing record", by: "Admin", value: 180,
  }];
  return db;
}

test("clearEmployeeLiability writes off only open issue lines and assigned assets", () => {
  const db = fixture();
  const original = JSON.parse(JSON.stringify(db)) as Db;
  const ledgerBefore = db.ledger.length;

  const next = clearEmployeeLiability(db, {
    employeeId: EMP, reason: "  Left without return  ", by: "Admin", at: "2026-02-01",
  });

  assert.notStrictEqual(next, db, "helper must return a new db object");
  assert.deepEqual(db, original, "input db must not be mutated");

  const issue = next.issues.find((i) => i.id === "is-clear");
  assert.ok(issue);
  assert.deepEqual(issue!.lines, [
    { productId: "p-1", qty: 10, unitCost: 350, returnedQty: 2, lostQty: 8 },
    { productId: "p-3", qty: 4, unitCost: 180, returnedQty: 4, lostQty: 0 },
  ]);
  assert.deepEqual(next.issues.find((i) => i.id === "is-other"), original.issues.find((i) => i.id === "is-other"));
  assert.deepEqual(next.issues.find((i) => i.id === "is-pending"), original.issues.find((i) => i.id === "is-pending"));

  assert.equal(next.damages.length, original.damages.length + 1);
  const writtenOff = next.damages[next.damages.length - 1];
  assert.match(writtenOff.id, /^dm-/);
  assert.deepEqual(
    { ...writtenOff, id: undefined },
    {
      id: undefined, date: "2026-02-01", productId: "p-1", qty: 7, kind: "Loss", source: "Employee Loss",
      employeeId: EMP, reference: "ISS-CLEAR", reason: "Left without return", by: "Admin", value: 2450,
    }
  );

  const asset = next.assets.find((a) => a.id === "as-1");
  assert.ok(asset);
  assert.equal(asset!.status, "Lost");
  assert.equal(asset!.holderType, "None");
  assert.equal(asset!.employeeId, "");
  assert.equal(asset!.departmentId, "");
  assert.equal(asset!.history.length, original.assets[0].history.length + 1);
  assert.deepEqual(asset!.history[asset!.history.length - 1], {
    date: "2026-02-01", action: "Marked lost at clearance", by: "Admin", note: "Left without return", employeeId: EMP,
  });
  assert.deepEqual(next.assets.find((a) => a.id === "as-2"), original.assets.find((a) => a.id === "as-2"));

  assert.equal(next.ledger.length, ledgerBefore, "stock was already decremented when the issue was made");
  assert.deepEqual(next.ledger, original.ledger);
});

test("clearEmployeeLiability makes no changes when nothing is outstanding", () => {
  const db = fixture();
  db.issues = db.issues.map((i) => i.id === "is-clear"
    ? { ...i, lines: i.lines.map((l) => ({ ...l, lostQty: l.qty - l.returnedQty })) }
    : i);
  db.assets = db.assets.map((a) => a.id === "as-1" ? { ...a, status: "Lost" as const, holderType: "None" as const, employeeId: "", departmentId: "" } : a);
  const original = JSON.parse(JSON.stringify(db)) as Db;

  const next = clearEmployeeLiability(db, { employeeId: EMP, reason: "Nothing held", by: "Admin", at: "2026-02-01" });

  assert.notStrictEqual(next, db);
  assert.deepEqual(next, original);
});
