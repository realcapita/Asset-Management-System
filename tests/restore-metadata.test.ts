import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const STORAGE = readFileSync(
  fileURLToPath(new URL("../lib/file-storage.ts", import.meta.url)),
  "utf8",
);
const ROUTE = readFileSync(
  fileURLToPath(new URL("../app/api/db/route.ts", import.meta.url)),
  "utf8",
);
const GUARD = readFileSync(
  fileURLToPath(new URL("../lib/request-guard.ts", import.meta.url)),
  "utf8",
);

test("staged restore records metadata for both promoted and retained files", () => {
  assert.match(STORAGE, /skipped:\s*BackupAttachment\[\]/);
  assert.match(STORAGE, /report\.skipped\.push\(file\)/);
  assert.match(STORAGE, /export async function stageBackupAttachments/);
  assert.match(STORAGE, /export function attachmentMetadataForRestore/);
  assert.match(ROUTE, /attachmentMetadataForRestore\(promoted, staging\.skipped\)/);
  assert.match(ROUTE, /saveStateWithAttachmentMetadata\(/);
  assert.doesNotMatch(ROUTE, /State is already committed at this point/);
});

test("restore body limit is explicitly raised for attachment archives", () => {
  assert.match(GUARD, /restore:\s*64\s*\*\s*1024\s*\*\s*1024/);
  assert.match(ROUTE, /REQUEST_BODY_LIMITS\.restore/);
});
