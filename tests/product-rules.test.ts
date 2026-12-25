import test from "node:test";
import assert from "node:assert/strict";
import { createProduct, normalizeDb, seedDb, stockMap, updateProduct, type Db } from "../lib/inventory-ops.ts";
import { validateState } from "../lib/validate-state.ts";

/* Product master-data rules (pure state ops, isolated fixtures — never the real DB). */

const fresh = (): Db => normalizeDb(seedDb())!;
const user = fresh().users[0];

function form(over: Partial<Parameters<typeof createProduct>[2]> = {}): Parameters<typeof createProduct>[2] {
  return {
    code: "tst-01", name: "  Test   Product  ", category: "Stationery", itemType: "Consumable", intendedFor: "General",
    baseUnit: "Piece", packUnit: "Carton", packSize: 20, unitWeightKg: 0, minStock: 5, unitCost: 10,
    vendorId: "", location: "Main Store", status: "Active", image: "", openingStock: 0, ...over,
  };
}
const created = (d: Db) => d.products[d.products.length - 1];

test("create normalises code, name and records opening stock in the ledger", () => {
  const r = createProduct(fresh(), user, form({ openingStock: 40 }));
  assert.equal(r.error, undefined);
  const p = created(r.db);
  assert.equal(p.code, "TST-01");
  assert.equal(p.name, "Test Product", "extra spaces are collapsed, letters are kept");
  assert.equal(stockMap(r.db.ledger)[p.id], 40);
  assert.equal(r.db.ledger.at(-1)?.ref, "OPEN-TST-01");
});

test("duplicate codes are rejected regardless of case", () => {
  const d = createProduct(fresh(), user, form()).db;
  assert.match(createProduct(d, user, form({ name: "Other" })).error ?? "", /already exists/);
});

test("counted units need whole pack sizes and whole opening stock; measured units allow decimals", () => {
  assert.match(createProduct(fresh(), user, form({ packSize: 2.5 })).error ?? "", /whole number/);
  assert.match(createProduct(fresh(), user, form({ openingStock: 3.5 })).error ?? "", /whole number/);
  const kg = createProduct(fresh(), user, form({ baseUnit: "Kg", packSize: 2.5, openingStock: 3.5 }));
  assert.equal(kg.error, undefined);
});

test("a product counted in Kg always weighs 1 kg per unit", () => {
  const r = createProduct(fresh(), user, form({ baseUnit: "Kg", unitWeightKg: 0 }));
  assert.equal(created(r.db).unitWeightKg, 1);
});

test("category spelling reuses the existing category", () => {
  const r = createProduct(fresh(), user, form({ category: "  stationery " }));
  assert.equal(created(r.db).category, "Stationery");
});

test("vendor must exist, and a new link must be to an active vendor", () => {
  assert.match(createProduct(fresh(), user, form({ vendorId: "missing" })).error ?? "", /does not exist/);
  const d = fresh();
  const v = d.vendors[0];
  const inactive: Db = { ...d, vendors: d.vendors.map((x) => (x.id === v.id ? { ...x, status: "Inactive" } : x)) };
  assert.match(createProduct(inactive, user, form({ vendorId: v.id })).error ?? "", /inactive/);
  // A product already linked to that vendor may keep it when edited.
  const linked = createProduct(d, user, form({ vendorId: v.id })).db;
  const p = created(linked);
  const later: Db = { ...linked, vendors: linked.vendors.map((x) => (x.id === v.id ? { ...x, status: "Inactive" } : x)) };
  assert.equal(updateProduct(later, p.id, { ...form({ vendorId: v.id }), name: "Renamed" }).error, undefined);
});

test("the base unit is locked once stock has moved", () => {
  const withStock = createProduct(fresh(), user, form({ openingStock: 10 })).db;
  const p = created(withStock);
  assert.match(updateProduct(withStock, p.id, form({ baseUnit: "Box" })).error ?? "", /cannot change/);
  const noStock = createProduct(fresh(), user, form()).db;
  assert.equal(updateProduct(noStock, created(noStock).id, form({ baseUnit: "Box" })).error, undefined);
});

test("server validation rejects duplicate codes and negative product numbers", () => {
  const d = createProduct(fresh(), user, form()).db;
  assert.equal(validateState(d).ok, true);
  const dup = { ...d, products: [...d.products, { ...created(d), id: "p-dup" }] };
  assert.equal(validateState(dup).ok, false);
  const neg = { ...d, products: d.products.map((p, i) => (i === 0 ? { ...p, unitCost: -1 } : p)) };
  assert.equal(validateState(neg).ok, false);
});

test("stock monitoring refuses a baseline of 0 (alerts would never fire)", async () => {
  const { confirmInitialStock } = await import("../lib/stock-monitoring.ts");
  const d = createProduct(fresh(), user, form()).db;
  const p = created(d);
  const actor = { id: user.id, name: user.name, role: user.role };
  const zero = confirmInitialStock(d, { productId: p.id, qty: 0, actor, canAdjust: true });
  assert.equal(zero.ok, false);
  assert.match(zero.ok ? "" : zero.error, /baseline of 0/);
  const withStock = createProduct(fresh(), user, form({ openingStock: 30 })).db;
  assert.equal(confirmInitialStock(withStock, { productId: created(withStock).id, qty: 30, actor, canAdjust: true }).ok, true);
});

test("product code and name must both be filled in and unique, with a message per field", async () => {
  const { productIdentityErrors } = await import("../lib/inventory-ops.ts");
  const d = createProduct(fresh(), user, form({ code: "MUG-1", name: "Steel Mug" })).db;
  assert.deepEqual(productIdentityErrors(d, { code: "", name: "" }), { code: "Product code is required.", name: "Product name is required." });
  const dup = productIdentityErrors(d, { code: "mug-1", name: "  steel   mug " });
  assert.match(dup.code ?? "", /already used by Steel Mug/);
  assert.match(dup.name ?? "", /already exists \(code MUG-1\)/);
  assert.match(createProduct(d, user, form({ code: "MUG-2", name: "STEEL MUG" })).error ?? "", /already exists/, "duplicate names are refused");
  const self = d.products.find((p) => p.code === "MUG-1")!;
  assert.deepEqual(productIdentityErrors(d, { code: "MUG-1", name: "Steel Mug" }, self.id), {}, "a product is not its own duplicate");
});

test("units per pack must be at least 1, and opening stock = packs × units + loose", () => {
  assert.match(createProduct(fresh(), user, form({ packSize: 0 })).error ?? "", /at least 1/);
  const r = createProduct(fresh(), user, form({ packSize: 50, openingStock: 4 * 50 + 5 }));
  assert.equal(r.error, undefined);
  assert.equal(stockMap(r.db.ledger)[created(r.db).id], 205);
});

test("mid stock alert must be above the minimum (or 0 = off); levels are red at minimum, amber at mid", async () => {
  const { stockLevel, stockAlerts } = await import("../lib/inventory-ops.ts");
  assert.match(createProduct(fresh(), user, form({ minStock: 10, midStock: 10 })).error ?? "", /mid stock alert must be higher/);
  assert.equal(createProduct(fresh(), user, form({ minStock: 10, midStock: 0 })).error, undefined, "0 turns the mid alert off");
  const p = { minStock: 10, midStock: 25 };
  assert.equal(stockLevel(p, 5), "min");
  assert.equal(stockLevel(p, 10), "min");
  assert.equal(stockLevel(p, 20), "mid");
  assert.equal(stockLevel(p, 26), "ok");
  assert.equal(stockLevel({ minStock: 10, midStock: 0 }, 20), "ok", "no mid alert when it is off");
  const d = createProduct(fresh(), user, form({ code: "AL-1", name: "Alert item", minStock: 10, midStock: 25, openingStock: 20 })).db;
  const alert = stockAlerts(d, stockMap(d.ledger)).find((a) => a.product.code === "AL-1");
  assert.equal(alert?.level, "mid");
});

test("only a never-used product can be deleted; it is hidden after reload and frees its code", async () => {
  const { deleteProduct, productDeleteBlocker, createReceipt } = await import("../lib/inventory-ops.ts");
  const d = createProduct(fresh(), user, form({ code: "DEL-1", name: "Mistake", openingStock: 10 })).db;
  const p = created(d);
  assert.equal(productDeleteBlocker(d, p), null, "an opening balance alone does not count as use");
  assert.match(deleteProduct(d, p.id, "Admin", " ").error ?? "", /reason/);
  const del = deleteProduct(d, p.id, "Admin", "Created twice");
  assert.equal(del.error, undefined);
  const reloaded = normalizeDb(del.db)!;
  assert.equal(reloaded.products.some((x) => x.id === p.id), false, "hidden after reload");
  assert.equal(reloaded.ledger.some((e) => e.productId === p.id), false, "its opening stock is hidden too");
  assert.equal(validateState(del.db).ok, true);
  assert.equal(createProduct(reloaded, user, form({ code: "DEL-1", name: "Mistake" })).error, undefined, "the code can be used again");

  const used = createReceipt(d, user, { vendorId: d.vendors[0].id, date: "2026-12-01", invoiceNo: "", challanNo: "", challanImage: "", receivedBy: "Store", destination: "Main Store", notes: "", lines: [{ productId: p.id, qty: 5, unitPrice: 1 }] }).db;
  assert.match(productDeleteBlocker(used, created(used)) ?? "", /Deactivate it instead/);
});
