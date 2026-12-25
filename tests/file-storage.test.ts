import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  validateFile,
  isSafeStoredName,
  isLegacyDataUrl,
  isFileId,
} from "../lib/file-storage.ts";
import { setupPgHarness, type PgHarness } from "./pg-harness.ts";

let harness: PgHarness;
let storeFile: typeof import("../lib/file-storage.ts").storeFile;
let getFile: typeof import("../lib/file-storage.ts").getFile;
let deleteFile: typeof import("../lib/file-storage.ts").deleteFile;
let listFiles: typeof import("../lib/file-storage.ts").listFiles;
let pool: { query: (sql: string, params?: unknown[]) => Promise<unknown> };

const TEST_USER = { id: "u-fs", name: "FS Test User", role: "Super Admin" };

before(async () => {
  harness = await setupPgHarness("rcims_ho_integration_test");
  const fsMod = await import("../lib/file-storage.ts");
  const pg = await import("../lib/db-pg.ts");
  storeFile = fsMod.storeFile;
  getFile = fsMod.getFile;
  deleteFile = fsMod.deleteFile;
  listFiles = fsMod.listFiles;
  pool = pg.getPool();
  await pool.query(
    `INSERT INTO users (id, name, role, active, backup_access, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (id) DO NOTHING`,
    [TEST_USER.id, TEST_USER.name, TEST_USER.role, true, true, "System", new Date().toISOString()],
  );
});

/* ─────────────────────────────────────────────
   Pure validation functions (no DB dependency)
   ───────────────────────────────────────────── */

test("validateFile accepts valid PNG", () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(100).fill(0)]);
  assert.equal(validateFile(png), "image/png");
});

test("validateFile accepts valid JPEG", () => {
  const jpg = Buffer.from([0xff, 0xd8, 0xff, ...new Array(100).fill(0)]);
  assert.equal(validateFile(jpg), "image/jpeg");
});

test("validateFile accepts valid WebP with a non-zero RIFF size", () => {
  const webp = Buffer.concat([
    Buffer.from("RIFF", "ascii"),
    Buffer.from([0x14, 0x00, 0x00, 0x00]),
    Buffer.from("WEBP", "ascii"),
    Buffer.alloc(12),
  ]);
  assert.equal(validateFile(webp), "image/webp");
});

test("validateFile accepts valid PDF", () => {
  const pdf = Buffer.from([0x25, 0x50, 0x44, 0x46, ...new Array(100).fill(0)]);
  assert.equal(validateFile(pdf), "application/pdf");
});

test("validateFile rejects empty buffer", () => {
  assert.equal(validateFile(Buffer.alloc(0)), null);
});

test("validateFile rejects unknown format", () => {
  const unknown = Buffer.from([0x00, 0x00, 0x00, 0x00, ...new Array(100).fill(0)]);
  assert.equal(validateFile(unknown), null);
});

test("validateFile rejects oversized buffer (> 5 MB)", () => {
  const oversized = Buffer.alloc(6 * 1024 * 1024);
  assert.equal(validateFile(oversized), null);
});

test("isSafeStoredName accepts UUID-based names", () => {
  assert.equal(isSafeStoredName("550e8400-e29b-41d4-a716-446655440000.png"), true);
  assert.equal(isSafeStoredName("a1b2c3d4-e5f6-7890-abcd-ef1234567890.pdf"), true);
  assert.equal(isSafeStoredName("550e8400-e29b-41d4-a716-446655440000"), true, "extensionless UUIDs are valid stored names");
});

test("isSafeStoredName rejects path traversal", () => {
  assert.equal(isSafeStoredName("../../../etc/passwd"), false);
  assert.equal(isSafeStoredName("..\\..\\windows\\system32"), false);
  assert.equal(isSafeStoredName("/etc/passwd"), false);
  assert.equal(isSafeStoredName("C:\\Windows\\System32"), false);
});

test("isLegacyDataUrl identifies Base64 data URLs", () => {
  assert.equal(isLegacyDataUrl("data:image/png;base64,iVBORw0KGgo"), true);
  assert.equal(isLegacyDataUrl("data:application/pdf;base64,JVBERi0"), true);
  assert.equal(isLegacyDataUrl("550e8400-e29b-41d4-a716-446655440000.png"), false);
  assert.equal(isLegacyDataUrl(""), false);
});

test("isFileId identifies UUID file IDs", () => {
  assert.equal(isFileId("550e8400-e29b-41d4-a716-446655440000"), true);
  assert.equal(isFileId("data:image/png;base64,abc"), false);
  assert.equal(isFileId(""), false);
});

/* ─────────────────────────────────────────────
   File storage CRUD (uses PostgreSQL metadata)
   ───────────────────────────────────────────── */

const testBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(50).fill(0)]);

test("storeFile saves a file and returns metadata", async () => {
  const result = await storeFile(testBuffer, "challan.pdf", TEST_USER.id);
  if (!result.ok) throw new Error(result.error);
  const file = result.file;
  assert.equal(file.originalName, "challan.pdf");
  assert.equal(file.mimeType, "image/png");
  assert.equal(file.size, testBuffer.length);
  assert.equal(file.uploadedBy, TEST_USER.id);
  assert.equal(file.receiptId, undefined);
  assert.match(file.id, /^[0-9a-fA-F-]{36}$/);
  assert.match(file.storedName, /^[0-9a-fA-F-]{36}\.pdf$/);
  const fsMod = await import("../lib/file-storage.ts");
  assert.ok(fs.existsSync(fsMod.filePathFor(file.storedName)), "file should exist on disk");
});

test("storeFile rejects invalid file type", async () => {
  const bad = Buffer.from([0x00, 0x00, 0x00, 0x00]);
  const result = await storeFile(bad, "bad.xyz", TEST_USER.id);
  assert.equal(result.ok, false);
  assert.equal(result.error, "Invalid or unsupported file type.");
});

test("storeFile sanitizes original filename", async () => {
  const result = await storeFile(testBuffer, "../../../etc/passwd", TEST_USER.id);
  assert.equal(result.ok, true);
  assert.match(result.file.originalName, /^_{6}etc_passwd$/);
});

test("getFile retrieves stored file metadata and path", async () => {
  const stored = await storeFile(testBuffer, "receipt.jpg", TEST_USER.id);
  assert.equal(stored.ok, true);
  const fileId = stored.file.id;
  const result = await getFile(fileId);
  assert.ok(result, "file should be found");
  assert.equal(result!.file.id, fileId);
  assert.equal(result!.file.originalName, "receipt.jpg");
  assert.ok(fs.existsSync(result!.filePath), "file path should exist on disk");
});

test("getFile returns null for non-existent file", async () => {
  assert.equal(await getFile("00000000-0000-0000-0000-000000000000"), null);
});

test("deleteFile removes file from disk and metadata", async () => {
  const stored = await storeFile(testBuffer, "temp.png", TEST_USER.id);
  assert.equal(stored.ok, true);
  const fileId = stored.file.id;
  const got = await getFile(fileId);
  assert.ok(got, "file should be retrievable before delete");
  const filePath = got.filePath;
  assert.ok(fs.existsSync(filePath), "file should exist before delete");

  const deleted = await deleteFile(fileId);
  assert.equal(deleted, true);
  assert.equal(fs.existsSync(filePath), false, "file should be removed from disk");

  assert.equal(await getFile(fileId), null, "file metadata should be gone");
});

test("deleteFile returns false for non-existent file", async () => {
  assert.equal(await deleteFile("00000000-0000-0000-0000-000000000000"), false);
});

test("listFiles returns all stored files", async () => {
  await storeFile(testBuffer, "file1.png", TEST_USER.id);
  const second = await storeFile(testBuffer, "file2.pdf", TEST_USER.id);
  assert.equal(second.ok, true, second.ok ? "" : second.error);

  const all = await listFiles();
  assert.ok(all.length >= 2, `expected at least 2 files, got ${all.length}`);
});

test("stageBackupAttachments rejects conflicting destination files", async () => {
  const fsMod = await import("../lib/file-storage.ts");
  const destination = path.dirname(fsMod.filePathFor("00000000-0000-4000-8000-000000000000.png"));
  fs.mkdirSync(destination, { recursive: true });
  const name = "550e8400-e29b-41d4-a716-446655440111.png";
  const existing = path.join(destination, name);
  const existingBuf = Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a, ...new Array(50).fill(1)]);
  fs.writeFileSync(existing, existingBuf);
  try {
    const sourceBuf = Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a, ...new Array(50).fill(2)]);
    const staged = await fsMod.stageBackupAttachments([{
      id: "550e8400-e29b-41d4-a716-446655440111", originalName: "restore.png", storedName: name,
      mimeType: "image/png", size: sourceBuf.length, uploadedBy: TEST_USER.id, uploadedAt: "2026-01-01", dataBase64: sourceBuf.toString("base64"),
    }]);
    assert.deepEqual(staged.conflicts, [name]);
  } finally {
    fs.unlinkSync(existing);
  }
});

test("discardStagedAttachments removes only staged files", async () => {
  const { stageBackupAttachments, discardStagedAttachments } = await import("../lib/file-storage.ts");
  const staged = await stageBackupAttachments([{
    id: "550e8400-e29b-41d4-a716-446655440112", originalName: "restore.png", storedName: "550e8400-e29b-41d4-a716-446655440112.png",
    mimeType: "image/png", size: 7, uploadedBy: "u-1", uploadedAt: "2026-01-01", dataBase64: Buffer.from("source!").toString("base64"),
  }]);
  await discardStagedAttachments(staged);
  assert.equal(fs.existsSync(path.join(process.env.IMS_UPLOAD_DIR!, "550e8400-e29b-41d4-a716-446655440112.png")), false);
});

after(async () => {
  await harness?.cleanup();
});
