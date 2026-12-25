import { before, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Db, AppUser } from "../lib/inventory-ops.ts";
import { configurePgTestTarget, ensureDisposableDatabase } from "./pg-test-target.ts";
import { assertSafeDisposableUploadDir } from "./test-target-guard.ts";

/* PG full business workflow verification against disposable scratch database
 * Uses rcims_ho_e2e_scratch (allowlisted) + isolated temp upload dir.
 * Covers: state persistence, inventory ops, attachments, backup/restore with bytes. */

const SCRATCH_DB = "rcims_ho_e2e_scratch";
configurePgTestTarget(SCRATCH_DB);

const UPLOAD_DIR = path.join(os.tmpdir(), `ims-pg-full-${Date.now()}`);
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
assertSafeDisposableUploadDir(UPLOAD_DIR);

before(async () => {
  await ensureDisposableDatabase(SCRATCH_DB);
});

// file-storage.ts resolves UPLOAD_DIR at import time; db-pg.ts imports it too.
// Setting the env before the dynamic imports keeps all file writes in temp storage.
const previousUploadDir = process.env.IMS_UPLOAD_DIR;
process.env.IMS_UPLOAD_DIR = UPLOAD_DIR;

const {
  initializeSchema,
  query,
  saveState,
  loadState,
  storeFile,
  getFileMeta,
  getFile,
} = await import("../lib/db-pg.ts");
const {
  seedDb,
  createReceipt,
  createIssue,
  createProduct,
  createVendor,
  stockMap,
  lowStock,
} = await import("../lib/inventory-ops.ts");
const { restoreBackupAttachments } = await import("../lib/file-storage.ts");

const ADMIN_USER: AppUser = {
  id: "admin-full-1",
  name: "Admin",
  role: "Super Admin",
  employeeId: "",
  active: true,
  backupAccess: false,
  createdBy: "System",
  createdAt: "2026-01-01",
};

test("PG full workflow: seed state persistence through inventory operations", async () => {
  await initializeSchema();
  await query("DELETE FROM app_state WHERE id = 1");

  // Insert admin user into SQL users table (needed for credential/session/attachment FKs)
  await query(
    "INSERT INTO users (id, name, role, active, backup_access, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING",
    [ADMIN_USER.id, ADMIN_USER.name, ADMIN_USER.role, ADMIN_USER.active, ADMIN_USER.backupAccess, ADMIN_USER.createdBy, ADMIN_USER.createdAt],
  );

  const vendorResult = createVendor(seedDb(), {
    name: "PG Full Workflow Vendor",
    contact: "",
    phone: "",
    email: "",
    address: "",
    notes: "",
    status: "Active",
  });
  assert.ok(!vendorResult.error, `Vendor created: ${vendorResult.error ?? ""}`);
  const vendor = vendorResult.db.vendors.find((v) => v.name === "PG Full Workflow Vendor");
  assert.ok(vendor, "Vendor persisted in working copy");

  const productResult = createProduct(vendorResult.db, ADMIN_USER, {
    code: "SKU-001",
    name: "A4 Paper (PG workflow)",
    category: "Stationery",
    itemType: "Consumable",
    intendedFor: "General",
    baseUnit: "ream",
    packUnit: "",
    packSize: 1,
    unitWeightKg: 0,
    minStock: 10,
    unitCost: 350,
    vendorId: vendor.id,
    location: "",
    status: "Active",
    image: "",
    openingStock: 50,
  });
  assert.ok(!productResult.error, `Product created: ${productResult.error ?? ""}`);

  const save1 = await saveState(JSON.stringify(productResult.db), null);
  assert.equal(save1.ok, true, "Seed state saved");
  if (!save1.ok) return;
  assert.equal(save1.version, 1, "Version is 1");

  const loaded = await loadState();
  assert.ok(loaded !== null, "State loads");
  if (!loaded) return;
  const parsed = JSON.parse(loaded.json) as Db;
  const p1 = parsed.products.find((p) => p.code === "SKU-001");
  assert.ok(p1, "Product persisted");
  assert.equal(p1?.name, "A4 Paper (PG workflow)", "Product name correct");
  assert.ok(parsed.vendors.some((v) => v.id === vendor.id), "Vendor persisted");
  assert.equal(stockMap(parsed.ledger)[p1.id], 50, "Opening stock persisted");
});

test("PG full workflow: receipt increases stock", async () => {
  const loaded = await loadState();
  assert.ok(loaded !== null, "State exists");
  if (!loaded) return;
  const db = JSON.parse(loaded.json) as Db;
  const version = loaded.version;

  const p1 = db.products.find((p) => p.code === "SKU-001");
  assert.ok(p1, "Product SKU-001 found");
  const vendor = db.vendors[0];
  assert.ok(vendor, "Vendor found");
  if (!p1 || !vendor) return;

  const result = createReceipt(db, ADMIN_USER, {
    vendorId: vendor.id,
    date: "2026-01-15",
    invoiceNo: "",
    challanNo: "CH-001",
    challanImage: "",
    receivedBy: "Receiver",
    destination: "Main Store",
    notes: "",
    lines: [{ productId: p1.id, qty: 20, unitPrice: 350 }],
  });

  assert.ok(!result.error, `Receipt created: ${result.error ?? ""}`);
  if (result.error) return;

  const stock = stockMap(result.db.ledger);
  assert.equal(stock[p1.id], 70, "Stock after receipt: 50 + 20 = 70");

  const saveOk = await saveState(JSON.stringify(result.db), version);
  assert.equal(saveOk.ok, true, "State saved after receipt");
  if (!saveOk.ok) return;
  assert.equal(saveOk.version, version + 1, "Version incremented");
});

test("PG full workflow: issue decreases stock", async () => {
  const loaded = await loadState();
  assert.ok(loaded !== null, "State exists");
  if (!loaded) return;
  const db = JSON.parse(loaded.json) as Db;
  const version = loaded.version;

  const p1 = db.products.find((p) => p.code === "SKU-001");
  assert.ok(p1, "Product SKU-001 found");
  if (!p1) return;

  const result = createIssue(db, ADMIN_USER, {
    recipientType: "Employee",
    usage: "Personal",
    employeeId: "e-1",
    departmentId: "",
    officeId: "",
    recipientName: "",
    recipientOrg: "",
    event: "",
    purpose: "",
    date: "2026-01-16",
    issuedBy: "Issuer",
    handover: "Direct",
    intermediary: "",
    notes: "",
    lines: [{ productId: p1.id, qty: 5 }],
  });

  assert.ok(!result.error, `Issue created: ${result.error ?? ""}`);
  if (result.error) return;

  const stock = stockMap(result.db.ledger);
  assert.equal(stock[p1.id], 65, "Stock after issue: 70 - 5 = 65");

  const saveOk = await saveState(JSON.stringify(result.db), version);
  assert.equal(saveOk.ok, true, "State saved after issue");
});

test("PG full workflow: low stock detection", async () => {
  const loaded = await loadState();
  assert.ok(loaded !== null, "State exists");
  if (!loaded) return;
  const db = JSON.parse(loaded.json) as Db;

  const p1 = db.products.find((p) => p.code === "SKU-001");
  assert.ok(p1, "Product SKU-001 found");
  if (!p1) return;

  const stock = stockMap(db.ledger);
  const ls = lowStock(db, stock);
  assert.equal(ls.find((p) => p.id === p1.id), undefined, "Product with stock above min is not low stock");

  // Add a product with very low stock via direct state manipulation
  const db2: Db = {
    ...db,
    products: [...db.products, {
      id: "p-2",
      code: "SKU-002",
      name: "Stapler",
      category: "Stationery",
      itemType: "Consumable",
      intendedFor: "General",
      baseUnit: "pcs",
      packUnit: "",
      packSize: 1,
      unitWeightKg: 0,
      minStock: 10,
      unitCost: 100,
      vendorId: "",
      location: "",
      status: "Active",
      image: "",
      createdAt: "2026-01-01",
      updatedAt: "2026-01-01",
    }],
  };
  const stock2 = stockMap(db2.ledger);
  const ls2 = lowStock(db2, stock2);
  assert.ok(ls2.find((p) => p.id === "p-2"), "Product with stock below min is low stock");
});

test("PG full workflow: file upload and retrieval", async () => {
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(100).fill(0)]);

  const result = await storeFile(pngBytes, "challan.pdf", ADMIN_USER.id);
  assert.equal(result.ok, true, `File upload succeeds: ${!result.ok ? result.error : ""}`);
  if (!result.ok) return;

  const meta = await getFileMeta(result.file.id);
  assert.ok(meta !== null, "File metadata retrievable");
  assert.equal(meta?.originalName, "challan.pdf", "Original name correct");
  assert.equal(Number(meta?.size), pngBytes.length, "Size correct");

  const file = await getFile(result.file.id);
  assert.ok(file !== null, "File retrieval succeeds");
  if (file) {
    assert.equal(Number(file.file.size), pngBytes.length, "Retrieved file size correct");
    assert.ok(fs.existsSync(file.filePath), "Physical file exists on disk");
  }
});

test("PG full workflow: backup and restore with attachment bytes", async () => {
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(50).fill(1)]);

  const report = await restoreBackupAttachments([{
    id: "00000000-0000-4000-8000-000000000001",
    originalName: "backup-challan.pdf",
    storedName: "00000000-0000-4000-8000-000000000001.pdf",
    mimeType: "image/png",
    size: pngBytes.length,
    uploadedBy: ADMIN_USER.id,
    uploadedAt: new Date().toISOString(),
    receiptId: null,
    dataBase64: pngBytes.toString("base64"),
  }]);

  assert.equal(report.restored, 1, `Backup attachment restored: ${JSON.stringify(report.failed)}`);
  assert.equal(report.failed.length, 0, "No backup failures");

  const destPath = path.join(UPLOAD_DIR, "00000000-0000-4000-8000-000000000001.pdf");
  assert.ok(fs.existsSync(destPath), "Restored physical file exists");

  const written = fs.readFileSync(destPath);
  assert.equal(written.length, pngBytes.length, "Written file size matches");
  assert.ok(written.equals(pngBytes), "Written file content matches");

  const meta = await getFileMeta("00000000-0000-4000-8000-000000000001");
  assert.ok(meta !== null, "Restored attachment metadata in DB");
  assert.equal(meta?.originalName, "backup-challan.pdf", "Restored original name correct");
});

test("PG full workflow: corrupt attachment rejected in backup restore", async () => {
  const report = await restoreBackupAttachments([{
    id: "00000000-0000-4000-8000-000000000002",
    originalName: "bad.pdf",
    storedName: "00000000-0000-4000-8000-000000000002.pdf",
    mimeType: "image/png",
    size: 10,
    uploadedBy: ADMIN_USER.id,
    uploadedAt: new Date().toISOString(),
    receiptId: null,
    dataBase64: "not-valid-base64!!!",
  }]);

  assert.equal(report.restored, 0, "Corrupt attachment not restored");
  assert.ok(report.failed.length > 0, "Corrupt attachment reported as failed");
});

after(async () => {
  try {
    await query("DELETE FROM uploaded_files WHERE id IN ('00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002') OR uploaded_by = $1", [ADMIN_USER.id]);
    await query("DELETE FROM credentials WHERE user_id = $1", [ADMIN_USER.id]);
    await query("DELETE FROM users WHERE id = $1", [ADMIN_USER.id]);
  } catch {}
  try {
    fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
  } catch {}
  if (previousUploadDir === undefined) delete process.env.IMS_UPLOAD_DIR;
  else process.env.IMS_UPLOAD_DIR = previousUploadDir;
});
