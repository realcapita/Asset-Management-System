import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isUuidBasedStoredName, recoverAttachmentsReadOnly } from "../lib/attachment-recovery.ts";
import { assertSafeDisposableUploadDir } from "./test-target-guard.ts";

// PostgreSQL-compatible restoration of the deleted attachment-classification
// coverage. No SQLite database or protected upload path is used.

test("isUuidBasedStoredName accepts canonical extensionless and extensioned UUID names", () => {
  assert.equal(isUuidBasedStoredName("0df9daf3-6cee-42c1-867e-9272b5063077"), true);
  assert.equal(isUuidBasedStoredName("550e8400-e29b-41d4-a716-446655440000"), true);
  assert.equal(isUuidBasedStoredName("838cafd8-ea2e-4e4d-a401-36c8eec9aa47.pdf"), true);
  assert.equal(isUuidBasedStoredName("A528C59A-9E81-40F1-B91D-A3EEF3D69968.PNG"), true);
});

test("isUuidBasedStoredName rejects traversal, absolute, spaced and non-UUID names", () => {
  for (const name of [
    "../etc/passwd", "/etc/passwd", "a/b.png", "with space.png", "..", "",
    "not-a-uuid", "abc123", "550e8400e29b41d4a716446655440000",
    "550e8400-e29b-41d4-a716-446655440000.tar.gz",
  ]) {
    assert.equal(isUuidBasedStoredName(name), false, `unsafe/non-canonical name must be rejected: ${name}`);
  }
});

test("recoverAttachmentsReadOnly treats extensionless UUIDs as safe and missing files as non-blocking", () => {
  const dir = assertSafeDisposableUploadDir(fs.mkdtempSync(path.join(os.tmpdir(), "pids-attachment-classify-")));
  try {
    const metadata = [
      {
        stored_name: "0df9daf3-6cee-42c1-867e-9272b5063077",
        original_name: "challan",
        mime_type: "image/png",
        size: 58,
      },
      {
        stored_name: "838cafd8-ea2e-4e4d-a401-36c8eec9aa47.pdf",
        original_name: "receipt.pdf",
        mime_type: "application/pdf",
        size: 200,
      },
    ];

    const report = recoverAttachmentsReadOnly(dir, metadata);
    assert.deepEqual(report.unsafePaths, []);
    assert.equal(report.blocked, false);
    assert.equal(report.missingFiles.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
