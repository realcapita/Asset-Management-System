import test, { after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { assertSafePgTestDatabaseUrl } from "./test-target-guard.ts";

const pgSource = readFileSync(fileURLToPath(new URL("../lib/db-pg.ts", import.meta.url)), "utf8");

let approvedDisposable = false;
try {
  if (process.env.DATABASE_URL?.trim()) {
    assertSafePgTestDatabaseUrl(process.env.DATABASE_URL);
    approvedDisposable = true;
  }
} catch {
  approvedDisposable = false;
}

const enabled =
  process.env.PG_INTEGRATION_TEST === "1" &&
  process.env.PG_INTEGRATION_APPROVED === "1" &&
  approvedDisposable;

test("PostgreSQL connection and schema initialization", { skip: !enabled }, async () => {
  const pg = await import("../lib/db-pg.ts");
  await pg.initializeSchema();
  const result = await pg.query("SELECT 1 AS ok");
  assert.equal(result.rows[0]?.ok, 1);
});

test("PostgreSQL app-state compare-and-set", { skip: !enabled }, async () => {
  const pg = await import("../lib/db-pg.ts");
  await pg.initializeSchema();
  await pg.upsertState('{"integration":"baseline"}', 1);
  const baseline = await pg.loadState();
  assert.ok(baseline);
  assert.equal(baseline.version, 1);

  const stale = await pg.saveState('{"integration":"stale"}', 999);
  assert.equal(stale.ok, false);
});

test("PostgreSQL transaction rollback", { skip: !enabled }, async () => {
  const pg = await import("../lib/db-pg.ts");
  await pg.initializeSchema();
  await assert.rejects(() => pg.transaction(async (client) => {
    await client.query("INSERT INTO counters (prefix, value) VALUES ('PG_TEST', 1) ON CONFLICT (prefix) DO UPDATE SET value = EXCLUDED.value");
    throw new Error("forced rollback");
  }));
  const row = await pg.queryOne<{ value: number }>("SELECT value FROM counters WHERE prefix = 'PG_TEST'");
  assert.ok(row === null || row.value === 0);
});

test("PostgreSQL enum declarations are idempotent", () => {
  assert.doesNotMatch(pgSource, /^CREATE TYPE /m);
  assert.match(pgSource, /CREATE TYPE item_type AS ENUM/);
  assert.match(pgSource, /EXCEPTION WHEN duplicate_object THEN NULL/);
});

test("PostgreSQL setup is transactional and locks setup state", () => {
  assert.match(pgSource, /SELECT json, version FROM app_state WHERE id = 1 FOR UPDATE/);
  assert.match(pgSource, /INSERT INTO credentials \(user_id, password_hash\)/);
  assert.match(pgSource, /INSERT INTO users/);
  assert.match(pgSource, /INSERT INTO role_permissions/);
});

test("PostgreSQL password update invalidates sessions atomically", () => {
  assert.match(pgSource, /export async function setPassword/);
  assert.match(pgSource, /INSERT INTO credentials[\s\S]*ON CONFLICT[\s\S]*DELETE FROM sessions WHERE user_id = \$1/);
});

test("PostgreSQL clear is transactional and does not truncate or unlink", () => {
  assert.match(pgSource, /export async function clearAppState/);
  assert.match(pgSource, /employee_transfers/);
  assert.match(pgSource, /uploaded_files/);
  assert.match(pgSource, /DELETE FROM app_state/);
  assert.doesNotMatch(pgSource, /clearAppState[\s\S]*TRUNCATE/i);
});

test("PostgreSQL attachment restore uses exact metadata upserts", () => {
  assert.match(pgSource, /restoreUploadedFileMetadata/);
  assert.match(pgSource, /ON CONFLICT \(id\) DO UPDATE/);
});

test("Backup and restore preserve optional attachment payload compatibility", () => {
  const routeSource = readFileSync(fileURLToPath(new URL("../app/api/db/route.ts", import.meta.url)), "utf8");
  assert.match(routeSource, /_attachments/);
  assert.match(routeSource, /action === "restore"/);
  assert.match(routeSource, /attachmentMetadataForRestore/);
  assert.match(routeSource, /saveStateWithAttachmentMetadata/);
});

test("Real PostgreSQL tests remain explicitly opt-in", () => {
  assert.equal(enabled, process.env.PG_INTEGRATION_TEST === "1" && Boolean(process.env.DATABASE_URL?.trim()));
});

test("PostgreSQL repeated schema initialization is idempotent", { skip: !enabled }, async () => {
  const pg = await import("../lib/db-pg.ts");
  await pg.initializeSchema();
  await pg.initializeSchema();
  const row = await pg.queryOne<{ table_name: string }>("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name='setup_limits'");
  assert.equal(row?.table_name, "setup_limits");
});

test("PostgreSQL concurrent counters remain consistent", { skip: !enabled }, async () => {
  const pg = await import("../lib/db-pg.ts");
  await pg.initializeSchema();
  await pg.query("INSERT INTO counters(prefix,value) VALUES ('PG_CONCURRENT',0) ON CONFLICT(prefix) DO UPDATE SET value=0");
  await Promise.all(Array.from({ length: 20 }, () => pg.query("UPDATE counters SET value=value+1 WHERE prefix='PG_CONCURRENT'")));
  const row = await pg.queryOne<{ value: number }>("SELECT value FROM counters WHERE prefix='PG_CONCURRENT'");
  assert.equal(row?.value, 20);
});

after(async () => {
  if (!enabled) return;
  const pg = await import("../lib/db-pg.ts");
  await pg.query("DELETE FROM counters WHERE prefix = 'PG_TEST'");
});

// approvedDisposableDatabaseUrl replaced by shared fail-closed guard in tests/test-target-guard.ts
