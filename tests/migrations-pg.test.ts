import test from "node:test";
import assert from "node:assert/strict";
import { assertSafePgTestDatabaseUrl } from "./test-target-guard.ts";
import { CURRENT_SCHEMA_VERSION } from "../lib/migrations.ts";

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

test("PostgreSQL schema migration ledger is created and reruns are idempotent", { skip: !enabled }, async () => {
  const pg = await import("../lib/db-pg.ts");
  await pg.initializeSchema();
  await pg.initializeSchema();

  const result = await pg.query("SELECT version, name FROM schema_migrations ORDER BY version");
  assert.deepEqual(result.rows, [{ version: CURRENT_SCHEMA_VERSION, name: "baseline_schema" }]);
});
