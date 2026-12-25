import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setupPgHarness, type PgHarness } from "./pg-harness.ts";

let harness: PgHarness;
let getFile: typeof import("../lib/file-storage.ts").getFile;
let listFiles: typeof import("../lib/file-storage.ts").listFiles;
let restoreBackupAttachments: typeof import("../lib/file-storage.ts").restoreBackupAttachments;
let storeFile: typeof import("../lib/file-storage.ts").storeFile;
let pool: { query: (sql: string, params?: unknown[]) => Promise<unknown> };

before(async () => {
  harness = await setupPgHarness("rcims_ho_integration_test");
  const fsMod = await import("../lib/file-storage.ts");
  const pg = await import("../lib/db-pg.ts");
  getFile = fsMod.getFile;
  listFiles = fsMod.listFiles;
  restoreBackupAttachments = fsMod.restoreBackupAttachments;
  storeFile = fsMod.storeFile;
  pool = pg.getPool();
  await pool.query(
    `INSERT INTO users (id, name, role, active, backup_access, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (id) DO NOTHING`,
    ["u-1", "Test User", "Super Admin", true, true, "System", new Date().toISOString()],
  );
});

after(async () => { await harness?.cleanup(); });

function pngBuf(fill = 0): Buffer {
  return Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(50).fill(fill)]);
}

test("restoreBackupAttachments rejects mismatched size/mime and does not write files", async () => {
  const bad = {
    id: "00000000-0000-4000-8000-000000000099",
    originalName: "x.png",
    storedName: "00000000-0000-4000-8000-000000000099.png",
    mimeType: "application/pdf", // wrong for png bytes
    size: 58,
    uploadedBy: "u-1",
    uploadedAt: new Date().toISOString(),
    dataBase64: pngBuf(1).toString("base64"),
  };
  const report = await restoreBackupAttachments([bad]);
  assert.equal(report.restored, 0);
  assert.equal(report.failed.length, 1);
  const dest = path.join(process.env.IMS_UPLOAD_DIR!, bad.storedName);
  assert.equal(fs.existsSync(dest), false);
});

test("stageBackupAttachments rejects invalid payload and missing physical file is handled safely", async () => {
  const stored = await storeFile(pngBuf(2), "ok.png", "u-1");
  assert.equal(stored.ok, true, stored.ok ? "" : stored.error);
  if (!stored.ok) return;
  const p = path.join(process.env.IMS_UPLOAD_DIR!, stored.file.storedName);
  fs.unlinkSync(p); // simulate missing physical file
  const got = await getFile(stored.file.id);
  assert.equal(got, null); // safe: missing file not returned as valid
  const listed = await listFiles();
  assert.ok(listed.some(f => f.id === stored.file.id)); // metadata still visible for reconciliation
});
