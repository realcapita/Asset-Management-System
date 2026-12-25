import test from "node:test";
import assert from "node:assert/strict";
import {
  cancelReceipt, createIssue, createProduct, createReceipt, findProductByName, nextProductCode, normalizeDb, seedDb, stockMap, type Db,
} from "../lib/inventory-ops.ts";
import { receivedQuantity } from "../lib/stock-monitoring.ts";
import { validateState } from "../lib/validate-state.ts";

/* Receiving rules (pure state ops, isolated fixtures — never the real DB). */

const fresh = (): Db => normalizeDb(seedDb())!;
const admin = fresh().users[0];
const firstProduct = (d: Db) => d.products.find((p) => p.status === "Active")!;
const stockOf = (d: Db, id: string) => stockMap(d.ledger)[id] ?? 0;
function receipt(d: Db, over: Partial<Parameters<typeof createReceipt>[2]> = {}) {
  return createReceipt(d, admin, {
    vendorId: d.vendors[0].id, date: "2026-12-01", invoiceNo: "", challanNo: "", challanImage: "", receivedBy: "Store", destination: "Main Store", notes: "",
    lines: [{ productId: firstProduct(d).id, qty: 10, unitPrice: 25 }], ...over,
  });
}

test("a vendor receipt no longer needs a challan number, but a given challan stays unique", () => {
  const d = fresh();
  const p = firstProduct(d);
  const r = receipt(d);
  assert.equal(r.error, undefined);
  assert.equal(stockOf(r.db, p.id), stockOf(d, p.id) + 10);
  assert.equal(r.db.products.find((x) => x.id === p.id)!.unitCost, 25, "the receipt price becomes the product's latest cost");
  const twice = receipt(receipt(d, { challanNo: "CH-1" }).db, { challanNo: "ch-1" });
  assert.match(twice.error ?? "", /already recorded/);
  assert.equal(receipt(receipt(d).db).error, undefined, "two receipts without challan are fine");
});

test("stock already in the office can be added without vendor or challan", () => {
  const d = fresh();
  const p = firstProduct(d);
  assert.match(receipt(d, { vendorId: "" }).error ?? "", /vendor/i, "a vendor receipt still needs a vendor");
  const r = receipt(d, { source: "Office", vendorId: "", challanNo: "SHOULD-BE-IGNORED", notes: "Found in store room" });
  assert.equal(r.error, undefined);
  const doc = r.db.receipts[0];
  assert.equal(doc.source, "Office");
  assert.equal(doc.vendorId, "");
  assert.equal(doc.challanNo, "");
  assert.equal(stockOf(r.db, p.id), stockOf(d, p.id) + 10);
  assert.equal(r.db.ledger.at(-1)?.party, "Existing office stock");
  assert.equal(validateState(r.db).ok, true);
});

test("a received receipt can be cancelled with a reason, taking its stock back out", () => {
  const d = receipt(fresh()).db;
  const p = firstProduct(d);
  const doc = d.receipts[0];
  assert.match(cancelReceipt(d, doc.id, "Admin", " ").error ?? "", /reason/);
  const c = cancelReceipt(d, doc.id, "Admin", "Wrong quantity");
  assert.equal(c.error, undefined);
  assert.equal(c.db.receipts[0].status, "Cancelled");
  assert.equal(stockOf(c.db, p.id), stockOf(d, p.id) - 10);
  assert.equal(receivedQuantity(c.db, p.id), receivedQuantity(d, p.id) - 10, "received-to-date excludes cancelled receipts");
  assert.equal(validateState(c.db).ok, true);
  assert.match(cancelReceipt(c.db, doc.id, "Admin", "again").error ?? "", /Only a received receipt/);
});

test("a receipt cannot be cancelled once its stock was given out", () => {
  const d0 = fresh();
  const p = d0.products.find((x) => x.status === "Active" && (stockMap(d0.ledger)[x.id] ?? 0) === 0) ?? (() => {
    const made = createProduct(d0, admin, { code: "ZZ-1", name: "Zero item", category: "Test", itemType: "Consumable", intendedFor: "General", baseUnit: "Piece", packUnit: "Box", packSize: 1, unitWeightKg: 0, minStock: 0, unitCost: 0, vendorId: "", location: "", status: "Active", image: "", openingStock: 0 });
    Object.assign(d0, made.db);
    return made.db.products.at(-1)!;
  })();
  const d = receipt(d0, { lines: [{ productId: p.id, qty: 10, unitPrice: 5 }] }).db;
  const issued = createIssue(d, admin, {
    recipientType: "Guest", usage: "Gift", employeeId: "", departmentId: "", officeId: "", recipientName: "Visitor", recipientOrg: "", event: "", purpose: "",
    date: "2026-12-02", issuedBy: "", handover: "Direct", intermediary: "", notes: "", lines: [{ productId: p.id, qty: 4 }],
  });
  assert.equal(issued.error, undefined);
  assert.match(cancelReceipt(issued.db, d.receipts[0].id, "Admin", "mistake").error ?? "", /already given out/);
});

test("product code suggestion and duplicate-name lookup", () => {
  const d = fresh();
  assert.equal(nextProductCode(d, "Steel mug"), "STE-001");
  const made = createProduct(d, admin, { code: "STE-001", name: "Steel  Mug", category: "Gift", itemType: "Consumable", intendedFor: "General", baseUnit: "Piece", packUnit: "Box", packSize: 1, unitWeightKg: 0, minStock: 0, unitCost: 0, vendorId: "", location: "", status: "Active", image: "", openingStock: 0 }).db;
  assert.equal(nextProductCode(made, "Steel bottle"), "STE-002");
  assert.equal(findProductByName(made, " steel mug ")?.code, "STE-001");
  assert.equal(findProductByName(made, "steel mug", made.products.at(-1)!.id), undefined, "a product is not its own duplicate");
});
