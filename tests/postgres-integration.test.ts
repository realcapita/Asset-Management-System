import test from "node:test";
import assert from "node:assert/strict";
import { assertSafePgTestDatabaseUrl } from "./test-target-guard.ts";

const databaseUrl = process.env.DATABASE_URL?.trim();
let approvedDisposable = false;
if (databaseUrl) {
  try {
    assertSafePgTestDatabaseUrl(databaseUrl);
    approvedDisposable = true;
  } catch {
    approvedDisposable = false;
  }
}

const isolatedPostgres =
  process.env.PG_INTEGRATION_TEST === "1" &&
  process.env.PG_INTEGRATION_APPROVED === "1" &&
  approvedDisposable;

test("PostgreSQL integration suite is explicitly opt-in and disposable-target only", { skip: !isolatedPostgres }, async () => {
  assert.ok(databaseUrl, "DATABASE_URL must be set");
  assertSafePgTestDatabaseUrl(databaseUrl);
  const pg = await import("../lib/db-pg.ts");
  await pg.initializeSchema();
  const result = await pg.query("SELECT 1 AS ok");
  assert.equal(result.rows[0]?.ok, 1);
});

test("PostgreSQL schema initialization creates app_state table", { skip: !isolatedPostgres }, async () => {
  assertSafePgTestDatabaseUrl(databaseUrl);
  const pg = await import("../lib/db-pg.ts");
  await pg.initializeSchema();
  const row = await pg.queryOne<{ table_name: string }>(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'app_state'",
  );
  assert.equal(row?.table_name, "app_state");
});
