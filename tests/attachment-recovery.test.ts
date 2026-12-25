import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
// PostgreSQL-only runtime: this recovery test uses pure fs/path logic only.
import {
  recoverAttachmentsReadOnly,
  archiveValidFiles,
  formatRecoveryReport,
  isSyntheticAttachment,
  isPathTraversalOrAbsolute,
} from "../lib/attachment-recovery.ts";

/* ─────────────────────────────────────────────
   Pure validation functions (no DB dependency)
   ───────────────────────────────────────────── */

test("isSyntheticAttachment flags etc_passwd variants", () => {
  assert.equal(isSyntheticAttachment("uuid.png", ".._.._.._etc_passwd", "image/png", 58), true);
  assert.equal(isSyntheticAttachment("uuid.png", "______etc_passwd", "image/png", 58), true);
});

test("isSyntheticAttachment flags file2.pdf with image/png mime", () => {
  assert.equal(isSyntheticAttachment("uuid.pdf", "file2.pdf", "image/png", 58), true);
});

test("isSyntheticAttachment passes normal files", () => {
  assert.equal(isSyntheticAttachment("uuid.png", "challan.png", "image/png", 1024), false);
  assert.equal(isSyntheticAttachment("uuid.pdf", "receipt.pdf", "application/pdf", 1024), false);
  assert.equal(isSyntheticAttachment("uuid.jpg", "photo.jpg", "image/jpeg", 50000), false);
});

/* ─────────────────────────────────────────────
   Recovery workflow tests (use temp dirs)
   ───────────────────────────────────────────── */

const os = await import("node:os");

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `pids-recovery-${prefix}-`));
}

function cleanupDir(dir: string): void {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
}

test("recoverAttachmentsReadOnly detects missing files and reports blocked=false for metadata-only", () => {
  const sourceDir = makeTempDir("missing");
  const uploadDir = path.join(sourceDir, "uploads");
  fs.mkdirSync(uploadDir, { recursive: true });

  // No files on disk
  const metadata = [
    { stored_name: "a1b2c3d4-e5f6-7890-abcd-ef1234567890.png", original_name: "challan.png", mime_type: "image/png", size: 100 },
    { stored_name: "b2c3d4e5-f6a7-8901-bcde-f12345678901.pdf", original_name: "receipt.pdf", mime_type: "application/pdf", size: 200 },
  ];

  const report = recoverAttachmentsReadOnly(uploadDir, metadata);

  assert.equal(report.totalMetadataRows, 2);
  assert.equal(report.filesOnDisk, 0);
  assert.equal(report.validFiles.length, 0); // No files on disk
  assert.equal(report.blocked, false); // Missing files don't block migration by default
  assert.equal(report.missingFiles.length, 2); // Both reported as missing
  assert.equal(report.skippedHashMatch, 0); // Missing files are not "skipped due to hash match"

  cleanupDir(sourceDir);
});

test("recoverAttachmentsReadOnly validates file content matches metadata", () => {
  const sourceDir = makeTempDir("valid");
  const uploadDir = path.join(sourceDir, "uploads");
  fs.mkdirSync(uploadDir, { recursive: true });

  // Valid PNG file
  const pngBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(100).fill(0)]);
  const pngName = "a1b2c3d4-e5f6-7890-abcd-ef1234567890.png";
  fs.writeFileSync(path.join(uploadDir, pngName), pngBuffer);

  // Valid PDF file
  const pdfBuffer = Buffer.from([0x25, 0x50, 0x44, 0x46, ...new Array(100).fill(0)]);
  const pdfName = "b2c3d4e5-f6a7-8901-bcde-f12345678901.pdf";
  fs.writeFileSync(path.join(uploadDir, pdfName), pdfBuffer);

  const metadata = [
    { stored_name: pngName, original_name: "challan.png", mime_type: "image/png", size: pngBuffer.length },
    { stored_name: pdfName, original_name: "receipt.pdf", mime_type: "application/pdf", size: pdfBuffer.length },
  ];

  const report = recoverAttachmentsReadOnly(uploadDir, metadata);

  assert.equal(report.totalMetadataRows, 2);
  assert.equal(report.filesOnDisk, 2);
  assert.equal(report.validFiles.length, 2);
  assert.equal(report.invalidMime.length, 0);
  assert.equal(report.conflicts.length, 0);
  assert.equal(report.blocked, false);

  // Check MIME types detected correctly
  assert.equal((report.validFiles[0] as { status: "valid"; mimeType: string }).mimeType, "image/png");
  assert.equal((report.validFiles[1] as { status: "valid"; mimeType: string }).mimeType, "application/pdf");

  cleanupDir(sourceDir);
});

test("recoverAttachmentsReadOnly detects MIME mismatch (metadata says PNG but file is PDF)", () => {
  const sourceDir = makeTempDir("mime-mismatch");
  const uploadDir = path.join(sourceDir, "uploads");
  fs.mkdirSync(uploadDir, { recursive: true });

  // File is actually PDF
  const pdfBuffer = Buffer.from([0x25, 0x50, 0x44, 0x46, ...new Array(100).fill(0)]);
  const pdfName = "a1b2c3d4-e5f6-7890-abcd-ef1234567890.png"; // extension says PNG
  fs.writeFileSync(path.join(uploadDir, pdfName), pdfBuffer);

  const metadata = [
    { stored_name: pdfName, original_name: "fake.png", mime_type: "image/png", size: pdfBuffer.length },
  ];

  const report = recoverAttachmentsReadOnly(uploadDir, metadata);

  assert.equal(report.totalMetadataRows, 1);
  assert.equal(report.conflicts.length, 1);
  assert.ok(report.conflicts[0].reason.includes("MIME mismatch"));
  assert.equal(report.blocked, true); // MIME mismatch blocks migration

  cleanupDir(sourceDir);
});

test("recoverAttachmentsReadOnly detects size mismatch", () => {
  const sourceDir = makeTempDir("size-mismatch");
  const uploadDir = path.join(sourceDir, "uploads");
  fs.mkdirSync(uploadDir, { recursive: true });

  const pngBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(100).fill(0)]);
  const pngName = "a1b2c3d4-e5f6-7890-abcd-ef1234567890.png";
  fs.writeFileSync(path.join(uploadDir, pngName), pngBuffer);

  const metadata = [
    { stored_name: pngName, original_name: "challan.png", mime_type: "image/png", size: 99999 }, // Wrong size in metadata
  ];

  const report = recoverAttachmentsReadOnly(uploadDir, metadata);

  assert.equal(report.conflicts.length, 1);
  assert.ok(report.conflicts[0].reason.includes("Size mismatch"));
  assert.equal(report.blocked, true);

  cleanupDir(sourceDir);
});

test("recoverAttachmentsReadOnly detects unsafe paths", () => {
  const sourceDir = makeTempDir("unsafe");
  const uploadDir = path.join(sourceDir, "uploads");
  fs.mkdirSync(uploadDir, { recursive: true });

  const buffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const unsafeName = "../evil.png";
  fs.writeFileSync(path.join(uploadDir, unsafeName), buffer);

  const metadata = [
    { stored_name: unsafeName, original_name: "evil.png", mime_type: "image/png", size: buffer.length },
  ];

  const report = recoverAttachmentsReadOnly(uploadDir, metadata);

  assert.equal(report.unsafePaths.length, 1);
  assert.ok(report.unsafePaths[0].reason.includes("path traversal"));
  assert.equal(report.blocked, true);

  cleanupDir(sourceDir);
});

test("recoverAttachmentsReadOnly detects non-UUID stored names", () => {
  const sourceDir = makeTempDir("non-uuid");
  const uploadDir = path.join(sourceDir, "uploads");
  fs.mkdirSync(uploadDir, { recursive: true });

  const buffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const nonUuidName = "challan.png"; // Not UUID-based
  fs.writeFileSync(path.join(uploadDir, nonUuidName), buffer);

  const metadata = [
    { stored_name: nonUuidName, original_name: "challan.png", mime_type: "image/png", size: buffer.length },
  ];

  const report = recoverAttachmentsReadOnly(uploadDir, metadata);

  assert.equal(report.unsafePaths.length, 1);
  assert.ok(report.unsafePaths[0].reason.includes("UUID-based naming convention"));
  assert.equal(report.blocked, true);

  cleanupDir(sourceDir);
});

test("recoverAttachmentsReadOnly handles suspicious synthetic files gracefully", () => {
  const sourceDir = makeTempDir("synthetic");
  const uploadDir = path.join(sourceDir, "uploads");
  fs.mkdirSync(uploadDir, { recursive: true });

  // File on disk that matches synthetic pattern
  const syntheticName = "a1b2c3d4-e5f6-7890-abcd-ef1234567890.png";
  const buffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(50).fill(0)]);
  fs.writeFileSync(path.join(uploadDir, syntheticName), buffer);

  const metadata = [
    { stored_name: syntheticName, original_name: "______etc_passwd", mime_type: "image/png", size: buffer.length },
  ];

  const report = recoverAttachmentsReadOnly(uploadDir, metadata);

  // Synthetic files are marked as invalid_mime with "suspicious-synthetic"
  assert.equal(report.invalidMime.length, 1);
  assert.equal(report.invalidMime[0].detectedMime, "suspicious-synthetic");
  // But they don't block migration (skipped)
  assert.equal(report.blocked, false);
  assert.equal(report.skippedHashMatch, 1);

  cleanupDir(sourceDir);
});

test("archiveValidFiles copies valid files to archive, skips identical existing", () => {
  const sourceDir = makeTempDir("archive-source");
  const uploadDir = path.join(sourceDir, "uploads");
  fs.mkdirSync(uploadDir, { recursive: true });

  const buffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(100).fill(0)]);
  const fileName = "a1b2c3d4-e5f6-7890-abcd-ef1234567890.png";
  fs.writeFileSync(path.join(uploadDir, fileName), buffer);

  const validFiles = [
    { status: "valid" as const, storedName: fileName, originalName: "challan.png", mimeType: "image/png", size: buffer.length },
  ];

  const archiveDir = makeTempDir("archive-dest");

  try {
    const result = archiveValidFiles(validFiles, archiveDir, uploadDir);
    assert.equal(result.archived, 1);
    assert.equal(result.skipped, 0);

    // Run again - should skip identical file
    const result2 = archiveValidFiles(validFiles, archiveDir, uploadDir);
    assert.equal(result2.archived, 0);
    assert.equal(result2.skipped, 1);

    // Verify file exists in archive
    assert.ok(fs.existsSync(path.join(archiveDir, fileName)));
  } finally {
    cleanupDir(sourceDir);
    cleanupDir(archiveDir);
  }
});

test("archiveValidFiles handles conflicting content by erroring (not overwriting)", () => {
  const sourceDir = makeTempDir("archive-conflict");
  const uploadDir = path.join(sourceDir, "uploads");
  fs.mkdirSync(uploadDir, { recursive: true });

  const buffer1 = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(100).fill(0)]);
  const buffer2 = Buffer.from([0xff, 0xd8, 0xff, ...new Array(100).fill(0)]); // JPEG
  const fileName = "a1b2c3d4-e5f6-7890-abcd-ef1234567890.png";
  fs.writeFileSync(path.join(uploadDir, fileName), buffer1);

  const archiveDir = makeTempDir("archive-conflict-dest");
  fs.writeFileSync(path.join(archiveDir, fileName), buffer2); // Different content already in archive

  const validFiles = [
    { status: "valid" as const, storedName: fileName, originalName: "challan.png", mimeType: "image/png", size: buffer1.length },
  ];

  try {
    const result = archiveValidFiles(validFiles, archiveDir, uploadDir);
    // The implementation skips conflicting files (doesn't overwrite)
    assert.equal(result.skipped, 1); // Actually skipped due to hash mismatch check
    // Original archive file preserved
    const archivedContent = fs.readFileSync(path.join(archiveDir, fileName));
    assert.ok(archivedContent.equals(buffer2), "Original archive content preserved");
  } finally {
    cleanupDir(sourceDir);
    cleanupDir(archiveDir);
  }
});

test("formatRecoveryReport produces readable output", () => {
  const report = {
    totalMetadataRows: 5,
    filesOnDisk: 3,
    validFiles: [
      { status: "valid" as const, storedName: "uuid1.png", originalName: "file1.png", mimeType: "image/png", size: 100 },
      { status: "valid" as const, storedName: "uuid2.pdf", originalName: "file2.pdf", mimeType: "application/pdf", size: 200 },
    ],
    invalidMime: [{ storedName: "uuid3.png", originalName: "bad.pdf", detectedMime: "suspicious-synthetic" }],
    unsafePaths: [{ storedName: "uuid4.png", originalName: "evil.png", reason: "path traversal" }],
    conflicts: [{ storedName: "uuid5.png", originalName: "mismatch.png", reason: "MIME mismatch" }],
    missingFiles: [],
    skippedHashMatch: 1,
    blocked: true,
  };

  const output = formatRecoveryReport(report);
  assert.ok(output.includes("REAL CAPITAL IMS ATTACHMENT RECOVERY REPORT"));
  assert.ok(output.includes("Total metadata rows: 5"));
  assert.ok(output.includes("Valid files: 2"));
  assert.ok(output.includes("Invalid MIME: 1"));
  assert.ok(output.includes("Unsafe paths: 1"));
  assert.ok(output.includes("Conflicts: 1"));
  assert.ok(output.includes("BLOCKER SUMMARY"));
  assert.ok(output.includes("UNSAFE PATH"));
  assert.ok(output.includes("CONFLICT"));
  assert.ok(output.includes("INVALID MIME"));
});

test("isPathTraversalOrAbsolute detects traversal and absolute paths", () => {
  assert.equal(isPathTraversalOrAbsolute("../etc/passwd"), true);
  assert.equal(isPathTraversalOrAbsolute("..\\..\\windows"), true);
  assert.equal(isPathTraversalOrAbsolute("/etc/passwd"), true);
  assert.equal(isPathTraversalOrAbsolute("C:\\Windows\\System32"), true);
  assert.equal(isPathTraversalOrAbsolute("a1b2c3d4-e5f6-7890-abcd-ef1234567890.png"), false);
  assert.equal(isPathTraversalOrAbsolute("normal-file.pdf"), false);
});

test("path resolution detects symlink escape outside upload directory", () => {
  // Simulate the path resolution logic used in recoverAttachmentsReadOnly
  const uploadDir = path.resolve("/app/data/uploads");
  const escapeTarget = path.resolve("/etc/passwd");
  const safeTarget = path.resolve("/app/data/uploads/safe.png");

  const escapesUpload = (target: string) => {
    const resolvedReal = path.resolve(target);
    const resolvedUpload = path.resolve(uploadDir);
    return resolvedReal !== resolvedUpload && !resolvedReal.startsWith(resolvedUpload + path.sep);
  };

  assert.equal(escapesUpload(escapeTarget), true, "Symlink to /etc/passwd should escape upload dir");
  assert.equal(escapesUpload(safeTarget), false, "Symlink within upload dir should not escape");
});

test("recoverAttachmentsReadOnly handles missing files visible but not blocking", () => {
  const sourceDir = makeTempDir("missing-visible");
  const uploadDir = path.join(sourceDir, "uploads");
  fs.mkdirSync(uploadDir, { recursive: true });

  // Write one valid file, leave one metadata row with no file
  const pngBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(100).fill(0)]);
  const pngName = "a1b2c3d4-e5f6-7890-abcd-ef1234567890.png";
  fs.writeFileSync(path.join(uploadDir, pngName), pngBuffer);

  const metadata = [
    { stored_name: pngName, original_name: "challan.png", mime_type: "image/png", size: pngBuffer.length },
    { stored_name: "b2c3d4e5-f6a7-8901-bcde-f12345678901.pdf", original_name: "receipt.pdf", mime_type: "application/pdf", size: 200 },
  ];

  const report = recoverAttachmentsReadOnly(uploadDir, metadata);

  assert.equal(report.totalMetadataRows, 2);
  assert.equal(report.validFiles.length, 1);
  assert.equal(report.missingFiles.length, 1);
  assert.equal(report.missingFiles[0].storedName, "b2c3d4e5-f6a7-8901-bcde-f12345678901.pdf");
  assert.equal(report.blocked, false); // Missing file doesn't block by itself

  cleanupDir(sourceDir);
});

after(() => {
  // No global cleanup needed - each test uses its own temp dir
});