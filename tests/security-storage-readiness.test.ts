import { test, before, after } from "node:test";
import { setupPgHarness, type PgHarness } from "./pg-harness.ts";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = (relative: string) => fs.readFileSync(path.join(repoRoot, relative), "utf8");

let harness: PgHarness;
before(async () => { harness = await setupPgHarness("rcims_ho_integration_test"); });
after(async () => { await harness?.cleanup(); });

test("upload origin gate rejects cross-origin Origin and Referer but accepts same-origin", async () => {
  const guard = await import("../lib/request-guard.ts");
  const url = "https://ims.example.test/api/uploads";
  const req = (headers: Record<string, string>) => new Request(url, { method: "POST", headers });

  assert.equal(guard.requestUploadOriginIsTrusted(req({})), true);
  assert.equal(guard.requestUploadOriginIsTrusted(req({ origin: url.slice(0, -"/api/uploads".length) })), true);
  assert.equal(guard.requestUploadOriginIsTrusted(req({ origin: "https://evil.test" })), false);
  assert.equal(guard.requestUploadOriginIsTrusted(req({ referer: "https://evil.test/page" })), false);
  assert.equal(guard.requestUploadOriginIsTrusted(req({ origin: url.slice(0, -"/api/uploads".length), referer: "https://evil.test/" })), false);
  assert.equal(guard.requestUploadOriginIsTrusted(req({ referer: "not a url" })), false);
});

test("original names are sanitized and content-disposition cannot be header-injected", async () => {
  const storage = await import("../lib/file-storage.ts");
  assert.equal(storage.sanitizeOriginalName("../../../etc/passwd"), "______etc_passwd");
  assert.equal(storage.sanitizeOriginalName('evil\r\nX-Injected: 1" .png'), "evil__X-Injected__1__.png");
  assert.equal(storage.sanitizeOriginalName("   "), null);
  assert.ok(!/[/\\]|\.\./.test(storage.sanitizeOriginalName("../../../etc/passwd") ?? ""));
  assert.equal(storage.isSafeUploadFileName("../../etc/passwd"), false);
  assert.equal(storage.isSafeUploadFileName("safe receipt.png"), true);

  const header = storage.contentDispositionFilename('evil\r\nX-Injected: 1" .png');
  assert.ok(!header.includes("\r") && !header.includes("\n"), "no CRLF in header");
  assert.ok(header.startsWith("inline; "));
  assert.ok(/filename\*=UTF-8''/i.test(header), "RFC 5987 filename required");
});

test("declared MIME must be allowlisted and match magic bytes", async () => {
  const storage = await import("../lib/file-storage.ts");
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
  assert.deepEqual(storage.validateDeclaredUpload(png, "image/png"), { ok: true, mimeType: "image/png" });
  assert.equal(storage.validateDeclaredUpload(png, "application/pdf").ok, false);
  assert.equal(storage.validateDeclaredUpload(png, "text/html").ok, false);
  assert.equal(storage.validateDeclaredUpload(png, null).ok, false);
  assert.equal(storage.extensionMatchesMime("receipt.pdf", "image/png"), false);
  assert.equal(storage.extensionMatchesMime("receipt.jpg", "image/jpeg"), true);
});

test("stored path resolution refuses traversal and unsafe names", async () => {
  const storage = await import("../lib/file-storage.ts");
  const base = path.resolve(harness.uploadsDir);
  assert.equal(storage.resolveUploadedFilePath("550e8400-e29b-41d4-a716-446655440000.png"), path.join(base, "550e8400-e29b-41d4-a716-446655440000.png"));
  assert.throws(() => storage.resolveUploadedFilePath("../secret.txt"), /unsafe|refus/i);
  assert.throws(() => storage.resolveUploadedFilePath("..\\..\\outside.png"), /unsafe|refus/i);
  assert.throws(() => storage.resolveUploadedFilePath("C:\\Windows\\System32\\drivers\\etc\\hosts"), /unsafe|refus/i);
  assert.throws(() => storage.resolveUploadedFilePath("not-a-uuid.png"), /unsafe|refus/i);
});

test("backup enumeration produces explicit warnings when attachments cannot be enumerated", async () => {
  const storage = await import("../lib/file-storage.ts");
  const failed = await storage.enumerateBackupAttachments({
    listFiles: async () => { throw new Error("db unavailable"); },
  });
  assert.deepEqual(failed.files, []);
  assert.ok(failed.warnings.length > 0);
  assert.ok(
    failed.warnings.some((w: string) => /attachment/i.test(w) && /omit/i.test(w)),
    "warning must state attachments/PII were omitted",
  );

  const partial = await storage.enumerateBackupAttachments({
    listFiles: async () => [{
      id: "550e8400-e29b-41d4-a716-446655440000",
      originalName: "x.png",
      storedName: "550e8400-e29b-41d4-a716-446655440000.png",
      mimeType: "image/png",
      size: 10,
      uploadedBy: "u-1",
      uploadedAt: "2026-01-01T00:00:00.000Z",
    }],
    getFile: async () => null,
  });
  assert.ok(partial.warnings.some((w: string) => /attachment/i.test(w)), "missing bytes must warn");
});

test("attachment recovery refuses ambiguous metadata instead of guessing", async () => {
  const recovery = await import("../lib/attachment-recovery.ts");
  const row = {
    stored_name: "550e8400-e29b-41d4-a716-446655440000.png",
    original_name: "challan.png",
    mime_type: "image/png",
    size: 58,
  };
  assert.equal(recovery.requireUniqueAttachmentMetadata([row], row.stored_name), row);
  assert.throws(
    () => recovery.requireUniqueAttachmentMetadata([row, { ...row, original_name: "other.png" }], row.stored_name),
    /ambiguous/i,
  );
  assert.throws(
    () => recovery.requireUniqueAttachmentMetadata([{ ...row, mime_type: "application/pdf" }], row.stored_name),
    /metadata/i,
  );
});

test("restore metadata refuses conflicting duplicate ids and keeps skipped rows", async () => {
  const storage = await import("../lib/file-storage.ts");
  const base = {
    id: "550e8400-e29b-41d4-a716-446655440123",
    originalName: "same-bytes.png",
    storedName: "550e8400-e29b-41d4-a716-446655440123.png",
    mimeType: "image/png",
    size: 58,
    uploadedBy: "u-1",
    uploadedAt: "2026-01-01T00:00:00.000Z",
    dataBase64: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(50).fill(0)]).toString("base64"),
  };
  await assert.rejects(
    () => storage.restoreBackupAttachmentMetadata([base, { ...base, uploadedBy: "u-2" }]),
    /ambiguous/i,
  );

  const fixtureUploadsDir = process.env.IMS_UPLOAD_DIR?.trim();
  assert.ok(fixtureUploadsDir, "IMS_UPLOAD_DIR must be configured by pg-harness");
  fs.mkdirSync(fixtureUploadsDir, { recursive: true });
  fs.writeFileSync(path.join(fixtureUploadsDir, base.storedName), Buffer.from(base.dataBase64, "base64"));
  const { query } = await import("../lib/db-pg.ts");
  const now = new Date().toISOString();
  await query(
    `INSERT INTO users (id, name, role, employee_id, active, backup_access, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
    ["u-1", "Uploader", "Super Admin", "", true, true, "System", now],
  );
  const staged = await storage.stageBackupAttachments([base]);
  assert.equal(staged.skipped.length, 1, "byte-identical file must be reported for metadata restoration");
  await storage.restoreBackupAttachmentMetadata(staged.skipped);
  const meta = await storage.getFileMeta(base.id);
  assert.equal(meta?.id, base.id, "skipped file metadata must not be lost");
});

test("migration/disposable target guard fails closed for protected and unknown databases", async () => {
  const { assertDisposableDatabaseName, describePgDatabase } = await import("../lib/pg-env.ts");
  assert.throws(() => assertDisposableDatabaseName("real_capital_ims_dev"), /refus|protected|allowlist|unknown/i);
  assert.throws(() => assertDisposableDatabaseName("production"), /refus|protected|allowlist|unsafe|unknown/i);
  assert.throws(() => assertDisposableDatabaseName("totally_unknown_db"), /refus|allowlist|unknown/i);
  assert.doesNotThrow(() => assertDisposableDatabaseName("rcims_ho_e2e_scratch"));
  const described = describePgDatabase("postgresql://user:secret@localhost:5432/rcims_ho_e2e_scratch");
  assert.ok(!described.includes("secret"), "target description must be redacted");
  assert.throws(() => assertDisposableDatabaseName("real_capital_ims_manual_test"), /refus|protected|allowlist|unknown/i);
});

test("upload routes gate cross-origin mutations after authorization and before storage", () => {
  for (const file of ["app/api/uploads/route.ts", "app/api/uploads/[fileId]/route.ts"]) {
    const src = source(file);
    const gate = src.indexOf("requestUploadOriginIsTrusted(req)");
    const auth = src.indexOf("sessionUser()");
    assert.ok(gate >= 0, `${file} must use the shared Origin gate`);
    assert.ok(auth >= 0 && auth < gate, `${file} must authorize before the Origin gate`);
    const bodyRead = src.indexOf("formData()");
    if (bodyRead >= 0) assert.ok(gate < bodyRead, `${file} must gate before reading the body`);
    const deleteCall = src.indexOf("deleteFile(");
    if (deleteCall >= 0) assert.ok(gate < deleteCall, `${file} must gate before storage deletion`);
  }
});

test("PostgreSQL auth support exposes revokeUserSessions", () => {
  const src = source("lib/db-pg.ts");
  assert.match(src, /export async function revokeUserSessions\(userId: string\): Promise<void>/);
  assert.match(src, /DELETE FROM sessions WHERE user_id = \$1/);
});
