import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ASSET_REPORTS,
  assignAsset,
  assetHolderReport,
  assetRegisterReport,
  assetReport,
  assetStatusConditionReport,
  assetValueReport,
  assetVerificationReport,
  changeAssetCondition,
  createAsset,
  returnAssetToStore,
  seedDb,
  transferAsset,
  verifyAsset,
  type AppUser,
  type Db,
} from "../lib/inventory-ops.ts";
import { validateState } from "../lib/validate-state.ts";

const SA: AppUser = {
  id: "u-1", name: "MD / Super Admin", role: "Super Admin", employeeId: "",
  active: true, backupAccess: true, createdBy: "System", createdAt: "2026-01-01",
};

function freshDb(): Db {
  return JSON.parse(JSON.stringify(seedDb())) as Db;
}

function register(db: Db, name: string, serial: string): ReturnType<typeof createAsset> {
  return createAsset(db, SA, {
    name, category: "IT Equipment", serial, vendorId: "", companyId: "c-1",
    purchaseDate: "2026-01-01", warrantyUntil: "", cost: 1000, condition: "New", notes: "", image: "",
  });
}

test("createAsset issues stable RC-FA tags and never reuses a saved tag", () => {
  const db = freshDb();
  const legacy = { ...db.assets[0], id: "as-legacy", tag: "AST-2025-0009", serial: "LEGACY-SN" };
  db.assets = [legacy];
  db.counters = { ...db.counters, AST: 9 };

  const first = register(db, "First", "SN-RCFA-1");
  assert.equal(first.error, undefined, first.error);
  assert.equal(first.db.assets[0].tag, "RC-FA-0001");
  assert.equal(first.db.counters["RC-FA"], 1);
  assert.ok(first.db.assets.some((a) => a.id === "as-legacy" && a.tag === "AST-2025-0009"), "legacy asset must remain untouched");

  const second = register(first.db, "Second", "SN-RCFA-2");
  assert.equal(second.db.assets[0].tag, "RC-FA-0002");

  const behind = freshDb();
  behind.counters["RC-FA"] = 1;
  behind.assets = [{ ...behind.assets[0], id: "as-saved", tag: "RC-FA-0007", serial: "SAVED-SN" }];
  const next = register(behind, "Third", "SN-RCFA-3");
  assert.equal(next.db.assets[0].tag, "RC-FA-0008", "tag generation must recover from stale counters");
});

test("assignment, transfer and return keep one holder and a complete timeline", () => {
  const created = register(freshDb(), "Lifecycle Laptop", "SN-LIFECYCLE");
  assert.equal(created.error, undefined, created.error);
  const id = created.db.assets[0].id;
  const departmentId = created.db.departments[0]?.id ?? "d-1";

  const assigned = assignAsset(created.db, id, "Employee", "e-1", SA.name, "Issued to employee");
  assert.equal(assigned.error, undefined, assigned.error);
  let asset = assigned.db.assets.find((a) => a.id === id)!;
  assert.equal(asset.status, "Assigned");
  assert.equal(asset.holderType, "Employee");
  assert.equal(asset.employeeId, "e-1");
  assert.equal(asset.departmentId, "");
  assert.equal(asset.history.at(-1)?.action, "Assigned");

  const duplicate = assignAsset(assigned.db, id, "Employee", "e-1", SA.name, "Duplicate");
  assert.equal(duplicate.error, "RC-FA-0001 is not in store (current: Assigned).");
  assert.equal(duplicate.db, assigned.db, "a rejected assignment must not change state");

  const transferred = transferAsset(assigned.db, id, "Department", departmentId, SA.name, "Desk reassignment");
  assert.equal(transferred.error, undefined, transferred.error);
  asset = transferred.db.assets.find((a) => a.id === id)!;
  assert.equal(asset.status, "Assigned", "transfer must preserve assigned status");
  assert.equal(asset.holderType, "Department");
  assert.equal(asset.departmentId, departmentId);
  assert.equal(asset.employeeId, "");
  const transferEvent = asset.history.at(-1)!;
  assert.equal(transferEvent.action, "Transferred");
  assert.ok(transferEvent.fromHolder, "transfer records previous holder");
  assert.ok(transferEvent.toHolder, "transfer records new holder");

  const sameHolder = transferAsset(transferred.db, id, "Department", departmentId, SA.name);
  assert.equal(sameHolder.error, "Asset is already assigned to this holder.");
  assert.equal(sameHolder.db, transferred.db);

  const returned = returnAssetToStore(transferred.db, id, SA.name, { condition: "Fair", note: "Returned with marks" });
  assert.equal(returned.error, undefined, returned.error);
  asset = returned.db.assets.find((a) => a.id === id)!;
  assert.equal(asset.status, "In Store");
  assert.equal(asset.holderType, "None");
  assert.equal(asset.employeeId, "");
  assert.equal(asset.departmentId, "");
  assert.equal(asset.condition, "Fair", "return can record observed condition");
  assert.equal(asset.history.at(-1)?.action, "Returned to store");
  assert.match(asset.history.at(-1)?.note ?? "", /Returned with marks/);
});

test("condition changes stay separate from lifecycle status", () => {
  const created = register(freshDb(), "Condition Laptop", "SN-CONDITION");
  const assigned = assignAsset(created.db, created.db.assets[0].id, "Employee", "e-1", SA.name);
  const id = assigned.db.assets[0].id;
  const before = JSON.stringify(assigned.db);

  const changed = changeAssetCondition(assigned.db, id, "Damaged", SA.name, "Screen crack observed");
  assert.equal(changed.error, undefined, changed.error);
  const asset = changed.db.assets.find((a) => a.id === id)!;
  assert.equal(asset.status, "Assigned", "condition change must not alter status");
  assert.equal(asset.condition, "Damaged");
  assert.equal(asset.history.at(-1)?.action, "Condition Changed");
  assert.match(asset.history.at(-1)?.note ?? "", /New → Damaged/);

  const unchanged = changeAssetCondition(changed.db, id, "Damaged", SA.name);
  assert.equal(unchanged.error, "Condition is already Damaged.");
  assert.equal(unchanged.db, changed.db);
  assert.equal(JSON.stringify(assigned.db), before, "input state must not be mutated");
});

test("physical verification records a discrepancy and can clear it", () => {
  const created = register(freshDb(), "Verified Laptop", "SN-VERIFY");
  const id = created.db.assets[0].id;

  const missing = verifyAsset(created.db, id, { found: false, by: SA.name, note: "Not found at head office" });
  assert.equal(missing.error, undefined, missing.error);
  let asset = missing.db.assets.find((a) => a.id === id)!;
  assert.equal(asset.discrepancy, true);
  assert.equal(asset.verification?.result, "Discrepancy");
  assert.equal(asset.verification?.by, SA.name);
  assert.equal(asset.history.at(-1)?.action, "Verification discrepancy");
  assert.equal(asset.history.at(-1)?.discrepancy, true);

  const found = verifyAsset(missing.db, id, { found: true, by: SA.name, note: "Located in store room", condition: "Good" });
  assert.equal(found.error, undefined, found.error);
  asset = found.db.assets.find((a) => a.id === id)!;
  assert.equal(asset.discrepancy, false);
  assert.equal(asset.verification?.result, "Matched");
  assert.equal(asset.condition, "Good", "verification can record observed condition");
  assert.equal(asset.history.at(-1)?.action, "Verified");

  const invalid = verifyAsset(found.db, "missing", { found: true, by: SA.name });
  assert.equal(invalid.error, "Asset not found.");
  assert.equal(invalid.db, found.db);

  assert.equal(validateState(found.db).ok, true, "verified state must pass server validation");
});

test("five lightweight asset reports use current lifecycle data", () => {
  assert.equal(ASSET_REPORTS.length, 5);
  assert.deepEqual(ASSET_REPORTS.map((r) => r.id), ["register", "holders", "status", "verification", "value"]);

  let db = freshDb();
  const first = register(db, "Report Laptop", "SN-REPORT-1");
  db = first.db;
  const id = first.db.assets[0].id;
  const assigned = assignAsset(db, id, "Employee", "e-1", SA.name);
  db = assigned.db;
  const verified = verifyAsset(db, id, { found: false, by: SA.name, note: "Missing" });
  db = verified.db;

  const registerReport = assetRegisterReport(db);
  assert.equal(registerReport.rows.length, db.assets.length);
  assert.match(registerReport.columns.join(","), /Asset Code,Asset ID/);
  assert.equal((registerReport.rows[0] as Record<string, unknown>)["Asset ID"], "RC-FA-0001");

  const holderReport = assetHolderReport(db);
  assert.ok(holderReport.rows.some((row) => String((row as Record<string, unknown>).Holder).includes("Demo Employee")));

  const statusReport = assetStatusConditionReport(db);
  assert.ok(statusReport.rows.some((row) => (row as Record<string, unknown>).Status === "Assigned"));

  const verificationReport = assetVerificationReport(db);
  const exception = verificationReport.rows[0] as Record<string, unknown>;
  assert.equal(exception.Discrepancy, "Yes");
  assert.equal(exception.Result, "Discrepancy");

  const valueReport = assetValueReport(db);
  assert.ok(valueReport.rows.length >= 2, "value report groups by office and category");

  for (const report of ASSET_REPORTS) {
    const built = assetReport(db, report.id);
    assert.equal(built.title, report.label);
    assert.ok(Array.isArray(built.columns));
    assert.ok(Array.isArray(built.rows));
  }
});

test("server validation rejects corrupt or duplicated asset lifecycle state", () => {
  const created = register(freshDb(), "Validation Laptop", "SN-VALIDATE");
  const assigned = assignAsset(created.db, created.db.assets[0].id, "Employee", "e-1", SA.name);
  assert.equal(validateState(assigned.db).ok, true);

  const negative = structuredClone(assigned.db);
  negative.assets[0].cost = -1;
  const badCost = validateState(negative);
  assert.equal(badCost.ok, false);
  assert.match(badCost.ok ? "" : badCost.error, /non-negative number/);

  const duplicate = structuredClone(assigned.db);
  duplicate.assets.push({ ...structuredClone(duplicate.assets[0]), id: "as-copy", tag: duplicate.assets[0].tag });
  const badTag = validateState(duplicate);
  assert.equal(badTag.ok, false);
  assert.match(badTag.ok ? "" : badTag.error, /Duplicate asset tag/);

  const badStatus = structuredClone(assigned.db);
  (badStatus.assets[0] as { status?: unknown }).status = "Archived";
  const bad = validateState(badStatus);
  assert.equal(bad.ok, false);
  assert.match(bad.ok ? "" : bad.error, /Invalid asset status/);
});
