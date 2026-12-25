import test from "node:test";
import assert from "node:assert/strict";
import {
  assetDeleteBlocker, assetHolderLabel, assetItemKey, assetItems, availableUnits, deleteAssets, updateAssetItem, assignAsset, changeAssetStatus, createAssets, markAssetFound,
  normalizeDb, returnAssetToStore, seedDb, transferAsset, type Db,
} from "../lib/inventory-ops.ts";
import { validateState } from "../lib/validate-state.ts";
import { suggestAssetCodes } from "../lib/org-rules.ts";

/* Asset register rules (pure state ops, isolated fixtures — never the real DB). */

const fresh = (): Db => normalizeDb(seedDb())!;
const user = fresh().users[0];
const office = () => fresh().companies[0].id;

/** Default codes LA-0001… one per unit; tests that register twice pass their own codes. */
function form(over: Partial<Parameters<typeof createAssets>[2]> = {}): Parameters<typeof createAssets>[2] {
  const quantity = over.quantity ?? 1;
  return {
    name: "Laptop", category: "IT Equipment", serial: "", vendorId: "", companyId: office(), purchaseDate: "", warrantyUntil: "",
    cost: 0, condition: "New", notes: "", image: "", quantity, codes: suggestAssetCodes("LA-0001", Math.max(0, quantity)), ...over,
  };
}

test("next asset codes are suggested from the first one", () => {
  assert.deepEqual(suggestAssetCodes("LAP-0007", 3), ["LAP-0007", "LAP-0008", "LAP-0009"]);
  assert.deepEqual(suggestAssetCodes("CHAIR", 3), ["CHAIR", "CHAIR-2", "CHAIR-3"]);
  assert.deepEqual(suggestAssetCodes("A9", 2), ["A9", "A10"]);
  assert.deepEqual(suggestAssetCodes(" ", 2), []);
});

test("registers several assets at once, each with its own tag and the typed asset code", () => {
  const r = createAssets(fresh(), user, form({ quantity: 3 }));
  assert.equal(r.error, undefined);
  const laptops = r.db.assets.filter((a) => a.name === "Laptop");
  assert.equal(laptops.length, 3);
  assert.deepEqual(laptops.map((a) => a.serial).sort(), ["LA-0001", "LA-0002", "LA-0003"]);
  assert.equal(new Set(laptops.map((a) => a.tag)).size, 3, "every asset gets a unique tag");
  assert.ok(laptops.every((a) => a.status === "In Store" && a.purchaseDate === ""), "acquisition can be left empty");
});

test("an asset code is required for every item", () => {
  assert.match(createAssets(fresh(), user, form({ codes: [" "] })).error ?? "", /asset code for every item/);
  assert.match(createAssets(fresh(), user, form({ quantity: 2, codes: ["A1"] })).error ?? "", /2 needed/);
});

test("asset codes must be unique in the form and across the register", () => {
  assert.match(createAssets(fresh(), user, form({ quantity: 2, codes: ["A1", "a1"] })).error ?? "", /entered twice/);
  const ok = createAssets(fresh(), user, form({ quantity: 2, codes: ["SN-9", "SN-10"] }));
  assert.equal(ok.error, undefined);
  const again = createAssets(ok.db, user, form({ codes: ["sn-9"] }));
  assert.match(again.error ?? "", /already used by another asset/, "codes stay unique across the register");
  assert.equal(again.db.assets.length, ok.db.assets.length, "nothing is saved when a code is taken");
});

test("quantity is limited and nothing is saved when one asset fails", () => {
  assert.match(createAssets(fresh(), user, form({ quantity: 0 })).error ?? "", /between 1 and/);
  assert.match(createAssets(fresh(), user, form({ quantity: 201 })).error ?? "", /between 1 and/);
  const d = fresh();
  const r = createAssets(d, user, form({ quantity: 2, companyId: "missing" }));
  assert.ok(r.error);
  assert.equal(r.db.assets.length, d.assets.length, "a failed batch leaves the register unchanged");
});

test("an asset can be assigned to a person who is not an employee, then transferred and returned", () => {
  const d = createAssets(fresh(), user, form()).db;
  const a = d.assets[0];
  assert.match(assignAsset(d, a.id, "Person", " ", "Admin").error ?? "", /person's name/);
  const assigned = assignAsset(d, a.id, "Person", "  Karim   Consultant ", "Admin");
  assert.equal(assigned.error, undefined);
  const held = assigned.db.assets.find((x) => x.id === a.id)!;
  assert.equal(held.holderType, "Person");
  assert.equal(assetHolderLabel(assigned.db, held), "Karim Consultant");
  assert.equal(validateState(assigned.db).ok, true);
  const emp = assigned.db.employees.find((e) => e.status === "Active")!;
  const moved = transferAsset(assigned.db, a.id, "Employee", emp.id, "Admin");
  assert.equal(moved.error, undefined);
  assert.equal(moved.db.assets.find((x) => x.id === a.id)!.holderName, "", "the person's name is cleared on transfer");
  const back = returnAssetToStore(assigned.db, a.id, "Admin");
  assert.equal(back.db.assets.find((x) => x.id === a.id)!.holderType, "None");
});

test("a lost asset can be marked as found and goes back to the store", () => {
  const d = createAssets(fresh(), user, form()).db;
  const a = d.assets[0];
  assert.match(markAssetFound(d, a.id, "Admin").error ?? "", /not marked lost/);
  const lost = changeAssetStatus(d, { assetId: a.id, status: "Lost", holderType: "None", by: "Admin", note: "Marked lost" }).db;
  const found = markAssetFound(lost, a.id, "Admin", { condition: "Fair", note: "Found in store room" });
  assert.equal(found.error, undefined);
  const after = found.db.assets.find((x) => x.id === a.id)!;
  assert.equal(after.status, "In Store");
  assert.equal(after.condition, "Fair");
  assert.equal(after.discrepancy, false);
  assert.equal(after.history.at(-1)?.action, "Found");
});

test("server validation requires a name for a person holder", () => {
  const d = createAssets(fresh(), user, form()).db;
  const bad = { ...d, assets: d.assets.map((a, i) => (i === 0 ? { ...a, status: "Assigned" as const, holderType: "Person" as const, holderName: "" } : a)) };
  assert.equal(validateState(bad).ok, false);
});

test("identical assets form one item with total, assigned and available counts and values", () => {
  let d = createAssets(fresh(), user, form({ quantity: 5, cost: 98000 })).db;
  d = createAssets(d, user, form({ name: " laptop ", category: "it  equipment", quantity: 2, cost: 90000, codes: ["LA-0006", "LA-0007"] })).db; // same item, different spelling
  d = createAssets(d, user, form({ name: "Office Chair", category: "Furniture", quantity: 3, cost: 14500, codes: suggestAssetCodes("OC-0001", 3) })).db;
  const laptops = () => assetItems(d.assets).find((i) => i.key === assetItemKey({ name: "Laptop", category: "IT Equipment" }))!;
  assert.equal(laptops().total, 7, "later registrations add to the same item");
  assert.equal(laptops().available, 7);

  const units = availableUnits(d.assets, laptops().key);
  assert.equal(units[0].serial, "LA-0001", "next available unit is the lowest serial");
  const emp = d.employees.find((e) => e.status === "Active")!;
  d = assignAsset(d, units[0].id, "Employee", emp.id, "Admin").db;
  d = changeAssetStatus(d, { assetId: units[1].id, status: "Under Repair", holderType: "None", by: "Admin", note: "" }).db;
  d = changeAssetStatus(d, { assetId: units[2].id, status: "Lost", holderType: "None", by: "Admin", note: "" }).db;
  d = changeAssetStatus(d, { assetId: units[3].id, status: "Disposed", holderType: "None", by: "Admin", note: "" }).db;

  const item = laptops();
  assert.deepEqual(
    { total: item.total, assigned: item.assigned, available: item.available, underRepair: item.underRepair, lost: item.lost, disposed: item.disposed },
    { total: 6, assigned: 1, available: 3, underRepair: 1, lost: 1, disposed: 1 },
    "disposed units are no longer owned; repair and lost are not available",
  );
  assert.equal(item.assignedValue, 98000);
  assert.equal(item.availableValue, 98000 + 90000 * 2, "values use each unit's own price");
  assert.equal(item.totalValue, 98000 * 4 + 90000 * 2);
  assert.equal(availableUnits(d.assets, item.key)[0].serial, "LA-0005", "the next free unit skips assigned/repair/lost/disposed ones");
  assert.equal(assetItems(d.assets).length, 2, "chairs are a separate item");
});

test("only unused units can be deleted, with a reason; deleted units are hidden and free their serial", () => {
  let d = createAssets(fresh(), user, form({ quantity: 3, cost: 1000 })).db;
  const [u1, u2, u3] = availableUnits(d.assets, assetItemKey({ name: "Laptop", category: "IT Equipment" }));
  const emp = d.employees.find((e) => e.status === "Active")!;
  d = assignAsset(d, u2.id, "Employee", emp.id, "Admin").db;
  d = returnAssetToStore(assignAsset(d, u3.id, "Employee", emp.id, "Admin").db, u3.id, "Admin").db;

  assert.match(deleteAssets(d, [u1.id], "Admin", " ").error ?? "", /reason/);
  assert.match(assetDeleteBlocker(d.assets.find((a) => a.id === u2.id)!) ?? "", /assigned to someone now/);
  assert.match(assetDeleteBlocker(d.assets.find((a) => a.id === u3.id)!) ?? "", /assigned before/, "a returned unit keeps its history");
  assert.ok(deleteAssets(d, [u1.id, u3.id], "Admin", "mistake").error, "a batch fails if any unit is blocked");

  const del = deleteAssets(d, [u1.id], "Admin", "Registered twice");
  assert.equal(del.error, undefined);
  const removed = del.db.assets.find((a) => a.id === u1.id)!;
  assert.equal(removed.removedReason, "Registered twice");
  assert.equal(removed.history.at(-1)?.action, "Deleted");
  assert.equal(assetItems(del.db.assets)[0].total, 2, "a deleted unit no longer counts");
  assert.equal(normalizeDb(del.db)!.assets.some((a) => a.id === u1.id), false, "deleted units are hidden after reload");
  assert.equal(validateState(del.db).ok, true);
  // Its serial can be used again.
  const reuse = { ...del.db, assets: [...del.db.assets, { ...removed, id: "as-new", tag: "RC-FA-9999", removedAt: undefined, removedBy: undefined, removedReason: undefined }] };
  assert.equal(validateState(reuse).ok, true, "the server allows re-using a deleted unit's serial");
});

test("editing an item corrects the name, category and value of all its units", () => {
  let d = createAssets(fresh(), user, form({ name: "Lapptop", quantity: 2, cost: 500 })).db;
  const key = assetItemKey({ name: "Lapptop", category: "IT Equipment" });
  assert.match(updateAssetItem(d, key, { name: " ", category: "x" }, "Admin").error ?? "", /required/);
  d = updateAssetItem(d, key, { name: "Laptop", category: "Computers", cost: 98000 }, "Admin").db;
  const item = assetItems(d.assets).find((i) => i.name === "Laptop")!;
  assert.equal(item.category, "Computers");
  assert.equal(item.total, 2);
  assert.equal(item.totalValue, 196000);
  assert.match(String(item.units[0].history.at(-1)?.note), /name Lapptop → Laptop/);
  const keep = updateAssetItem(d, item.key, { name: "Laptop", category: "Computers", cost: null }, "Admin").db;
  assert.equal(assetItems(keep.assets)[0].totalValue, 196000, "empty value keeps each unit's price");
});
