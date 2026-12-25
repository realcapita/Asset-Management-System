import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { seedDb, normalizeDb, type Db } from "../lib/inventory-ops.ts";
import { setupPgHarness, type PgHarness } from "./pg-harness.ts";

let harness: PgHarness;
let loadState: typeof import("../lib/db-pg.ts").loadState;
let query: typeof import("../lib/db-pg.ts").query;
let storeFile: typeof import("../lib/file-storage.ts").storeFile;
let getFile: typeof import("../lib/file-storage.ts").getFile;

before(async () => {
  harness = await setupPgHarness("rcims_ho_integration_test");
  const pg = await import("../lib/db-pg.ts");
  loadState = pg.loadState;
  query = pg.query;
  const fsMod = await import("../lib/file-storage.ts");
  storeFile = fsMod.storeFile;
  getFile = fsMod.getFile;
});

/* ─────────────────────────────────────────────
   Backup / Restore lifecycle tests
   ───────────────────────────────────────────── */

function freshDbState(): string {
  return JSON.stringify(seedDb());
}

async function upsertState(stateJson: string, version: number = 1): Promise<void> {
  const now = new Date().toISOString();
  await query("DELETE FROM app_state WHERE id = 1");
  await query(
    "INSERT INTO app_state (id, json, version, updated_at) VALUES (1, $1, $2, $3)",
    [stateJson, version, now],
  );
}

test("backup returns complete unredacted state", async () => {
  await query("DELETE FROM app_state WHERE id = 1");
  await upsertState(freshDbState(), 1);

  const s = await loadState();
  assert.ok(s, "state should exist");
  const parsed = JSON.parse(s.json);
  assert.ok(parsed.users, "backup should include users");
  assert.ok(parsed.products, "backup should include products");
  assert.ok(parsed.receipts, "backup should include receipts");
  assert.ok(parsed.issues, "backup should include issues");
  assert.ok(parsed.ledger, "backup should include ledger");
  assert.ok(parsed.settings, "backup should include settings");
  assert.ok(parsed.perms, "backup should include permissions");
});

test("backup includes file references (challanImage as file ID)", async () => {
  await query("DELETE FROM app_state WHERE id = 1");
  const db = seedDb();
  db.receipts.push({
    id: "rc-1",
    no: "GRN-2026-0001",
    date: "2026-01-15",
    vendorId: "v-1",
    invoiceNo: "INV-001",
    challanNo: "CH-001",
    challanImage: "550e8400-e29b-41d4-a716-446655440000",
    receivedBy: "Receiver",
    destination: "Main Store",
    notes: "",
    lines: [],
    status: "Received",
    createdBy: "Manager",
  } as unknown as Db["receipts"][number]);
  await upsertState(JSON.stringify(db), 1);

  const s = await loadState();
  assert.ok(s);
  const parsed = JSON.parse(s.json);
  const receipt = (parsed.receipts as Array<Record<string, unknown>>).find((r) => r.id === "rc-1");
  assert.ok(receipt, "receipt should be in backup");
  assert.equal(receipt.challanImage, "550e8400-e29b-41d4-a716-446655440000");
});

test("restore preserves database records", async () => {
  await query("DELETE FROM app_state WHERE id = 1");
  const db = seedDb();
  db.products[0].unitCost = 999;
  db.products[0].minStock = 20;
  await upsertState(JSON.stringify(db), 1);

  const s = await loadState();
  assert.ok(s);
  const restored = normalizeDb(JSON.parse(s.json));
  assert.ok(restored, "restored state should be valid");
  assert.equal(restored.products[0].unitCost, 999);
  assert.equal(restored.products[0].minStock, 20);
});

test("restore rejects invalid backup shape", () => {
  assert.equal(normalizeDb(null), null, "null should be rejected");
  assert.equal(normalizeDb({}), null, "empty object should be rejected");
  assert.equal(normalizeDb({ users: [], products: [], ledger: [] }), null, "no users should be rejected");
  assert.ok(normalizeDb(seedDb()), "seed data should be valid");
});

test("file reference survives backup/restore cycle", async () => {
  await query("DELETE FROM app_state WHERE id = 1");
  const db = seedDb();
  const now = new Date().toISOString();
  await query(
    `INSERT INTO users (id, name, role, employee_id, active, backup_access, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (id) DO NOTHING`,
    ["u-1", "Test User", "Super Admin", "", true, true, "System", now],
  );
  await query(
    `INSERT INTO vendors (id, name, status, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING`,
    ["v-1", "Vendor 1", "Active", now],
  );
  await query(
    `INSERT INTO receipts (id, no, date, vendor_id, invoice_no, challan_no, challan_image, received_by, destination, notes, status, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (id) DO NOTHING`,
    ["rc-1", "GRN-2026-0001", "2026-01-15", "v-1", "INV-001", "CH-001", "", "Receiver", "Main Store", "", "Received", "Manager", now],
  );

  const testBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(50).fill(0)]);
  const fileResult = await storeFile(testBuffer, "challan.png", "u-1", "rc-1");
  assert.ok(fileResult.ok, fileResult.ok ? "file should be stored" : fileResult.error);

  db.receipts.push({
    id: "rc-1",
    no: "GRN-2026-0001",
    date: "2026-01-15",
    vendorId: "v-1",
    invoiceNo: "INV-001",
    challanNo: "CH-001",
    challanImage: fileResult.file.id,
    receivedBy: "Receiver",
    destination: "Main Store",
    notes: "",
    lines: [],
    status: "Received",
    createdBy: "Manager",
  } as unknown as Db["receipts"][number]);
  await upsertState(JSON.stringify(db), 1);

  const s = await loadState();
  assert.ok(s);
  const parsed = JSON.parse(s.json);
  const receipt = (parsed.receipts as Array<Record<string, unknown>>).find((r) => r.id === "rc-1");
  assert.ok(receipt);
  assert.equal(receipt.challanImage, fileResult.file.id);

  const fileInfo = await getFile(fileResult.file.id);
  assert.ok(fileInfo, "file should still exist on disk");
  assert.equal(fileInfo.file.originalName, "challan.png");
});

after(async () => {
  await harness?.cleanup();
});
