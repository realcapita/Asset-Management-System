import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { setupPgHarness, type PgHarness } from "./pg-harness.ts";
import type { AttachmentMetadata } from "../lib/db-pg.ts";

let harness: PgHarness;
let pg: typeof import("../lib/db-pg.ts");

const USER = {
  id: "u-1",
  name: "Restore Owner",
  role: "Super Admin",
  active: true,
  backupAccess: true,
  createdBy: "System",
  createdAt: "2026-01-01T00:00:00.000Z",
};
const BEFORE = JSON.stringify({ users: [USER], marker: "before", versionMarker: "before" });
const AFTER = JSON.stringify({ users: [USER], marker: "after" });

function metadata(id: string, storedName: string): AttachmentMetadata {
  return {
    id,
    originalName: "challan.png",
    storedName,
    mimeType: "image/png",
    size: 2,
    uploadedBy: USER.id,
    uploadedAt: "2026-01-01T00:00:00.000Z",
    receiptId: null,
  };
}

async function seedVersionedState(json: string, version: number): Promise<void> {
  await pg.query(
    `INSERT INTO app_state (id, json, version, updated_at) VALUES (1, $1::jsonb, $2, NOW())
     ON CONFLICT (id) DO UPDATE SET json = EXCLUDED.json, version = EXCLUDED.version, updated_at = NOW()`,
    [json, version],
  );
}

before(async () => {
  harness = await setupPgHarness("rcims_ho_readiness_test");
  pg = await import("../lib/db-pg.ts");
});

after(async () => {
  await harness?.cleanup();
});

test("restore commits state and attachment metadata in one transaction", async () => {
  await seedVersionedState(BEFORE, 7);
  await pg.query("DELETE FROM uploaded_files");

  const outcome = await pg.saveStateWithAttachmentMetadata(AFTER, 7, [
    metadata("file-1", "one.png"),
    metadata("file-2", "two.png"),
  ]);
  assert.equal(outcome.ok, true, outcome.ok ? "" : JSON.stringify(outcome));
  assert.equal(outcome.version, 8);

  const state = await pg.loadState();
  assert.equal(state?.version, 8);
  assert.equal(JSON.parse(state?.json ?? "{}").marker, "after");
  const rows = await pg.queryMany<{ id: string }>("SELECT id FROM uploaded_files ORDER BY id");
  assert.deepEqual(rows.map((r) => r.id), ["file-1", "file-2"]);
});

test("a conflicting metadata row rolls back the restored state version", async () => {
  await seedVersionedState(BEFORE, 11);
  await pg.query("DELETE FROM uploaded_files");

  await assert.rejects(
    pg.saveStateWithAttachmentMetadata(AFTER, 11, [
      metadata("file-3", "shared.png"),
      metadata("file-4", "shared.png"),
    ]),
    /duplicate key|unique/i,
  );

  const state = await pg.loadState();
  assert.equal(state?.version, 11, "a failed metadata upsert must not advance the state version");
  assert.equal(
    JSON.parse(state?.json ?? "{}").marker,
    "before",
    "a failed metadata upsert must not replace the state JSON",
  );
  const rows = await pg.queryMany<{ id: string }>("SELECT id FROM uploaded_files");
  assert.deepEqual(rows, [], "no partial metadata row may survive a rolled-back restore");
});
