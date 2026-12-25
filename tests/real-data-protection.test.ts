import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { setupPgHarness, type PgHarness } from "./pg-harness.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const realSqlitePath = path.join(repoRoot, "data", "pids.sqlite");
const realUploadsDir = path.join(repoRoot, "data", "uploads");

/** Hash of the legacy SQLite file, or "absent" when it is not on disk (it is never recreated). */
function realSqliteHash(): string {
  if (!fs.existsSync(realSqlitePath)) return "absent";
  return crypto.createHash("sha256").update(fs.readFileSync(realSqlitePath)).digest("hex");
}
function realUploadsListing(): string[] {
  return fs.existsSync(realUploadsDir) ? fs.readdirSync(realUploadsDir).sort() : [];
}

let harness: PgHarness;
before(async () => { harness = await setupPgHarness("rcims_ho_integration_test"); });

test("disposable PostgreSQL fixture operations never touch real legacy project data", async () => {
  const hashBefore = realSqliteHash();
  const uploadsBefore = realUploadsListing();

  const { storeFile, deleteFile } = await import("../lib/file-storage.ts");
  const { queryOne, query } = await import("../lib/db-pg.ts");

  const row = await queryOne<{ current_database: string }>("SELECT current_database()");
  assert.equal(row?.current_database, "rcims_ho_integration_test");
  const now = new Date().toISOString();
  await query(
    `INSERT INTO users (id, name, role, employee_id, active, backup_access, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
    ["u-1", "Probe User", "Super Admin", "", true, true, "System", now],
  );

  const buffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(50).fill(0)]);
  const result = await storeFile(buffer, "real-data-protection-probe.png", "u-1");
  assert.equal(result.ok, true, result.ok ? undefined : result.error);
  if (result.ok) await deleteFile(result.file.id);

  assert.equal(realSqliteHash(), hashBefore, "data/pids.sqlite must remain unchanged");
  assert.deepEqual(realUploadsListing(), uploadsBefore, "data/uploads must remain unchanged");
});

after(async () => { await harness?.cleanup(); });
