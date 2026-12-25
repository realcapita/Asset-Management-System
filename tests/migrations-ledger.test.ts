import test from "node:test";
import assert from "node:assert/strict";
import { CURRENT_SCHEMA_VERSION, MIGRATIONS, runPgMigrations } from "../lib/migrations.ts";

// PostgreSQL-compatible restoration of the deleted migration-ledger coverage.
// The fake here only records SQL calls; real PostgreSQL schema behavior is
// covered separately by the disposable-PG schema tests.

type QueryCall = { sql: string; params?: unknown[] };

function fakeClient(options: {
  applied?: Array<{ version: number; name: string }>;
  tables?: string[];
} = {}): { client: never; calls: QueryCall[] } {
  const calls: QueryCall[] = [];
  const tables = new Set(options.tables ?? [
    ...MIGRATIONS.flatMap((m) => [...m.requiredTables, ...(m.pgRequiredTables ?? [])]),
  ]);
  const client = {
    async query(sql: string, params?: unknown[]) {
      calls.push({ sql, params });
      if (/CREATE TABLE IF NOT EXISTS schema_migrations/i.test(sql)) return { rows: [] };
      if (/SELECT version, name FROM schema_migrations/i.test(sql)) return { rows: options.applied ?? [] };
      if (/information_schema\.tables/i.test(sql)) {
        const requested = (params?.[0] as string[] | undefined) ?? [];
        return { rows: requested.filter((name) => tables.has(name)).map((table_name) => ({ table_name })) };
      }
      return { rows: [] };
    },
  };
  return { client: client as never, calls };
}

test("migration ledger declares one ordered PostgreSQL baseline", () => {
  assert.ok(MIGRATIONS.length >= 1);
  assert.equal(CURRENT_SCHEMA_VERSION, Math.max(...MIGRATIONS.map((m) => m.version)));
  const versions = MIGRATIONS.map((m) => m.version);
  assert.deepEqual(versions, [...versions].sort((a, b) => a - b));
  assert.equal(new Set(versions).size, versions.length);
  for (const migration of MIGRATIONS) {
    assert.ok(migration.requiredTables.includes("app_state"));
    assert.ok(migration.pgRequiredTables?.includes("users"));
  }
});

test("runPgMigrations records the baseline after verifying all required PostgreSQL tables", async () => {
  const { client, calls } = fakeClient();
  await runPgMigrations(client);

  const insert = calls.find((call) => /INSERT INTO schema_migrations/i.test(call.sql));
  assert.ok(insert, "the baseline must be recorded");
  assert.deepEqual(insert.params, [1, "baseline_schema"]);

  const tableCheck = calls.find((call) => /information_schema\.tables/i.test(call.sql));
  assert.ok(tableCheck);
  const requested = tableCheck.params?.[0] as string[];
  assert.ok(requested.includes("users"), "the PostgreSQL-only users table must be required");
  assert.ok(requested.includes("setup_limits"));
});

test("runPgMigrations is idempotent for an already recorded version", async () => {
  const { client, calls } = fakeClient({ applied: [{ version: 1, name: "baseline_schema" }] });
  await runPgMigrations(client);
  assert.equal(calls.some((call) => /INSERT INTO schema_migrations/i.test(call.sql)), false);
});

test("runPgMigrations refuses a renamed or unknown recorded migration", async () => {
  const renamed = fakeClient({ applied: [{ version: 1, name: "different_name" }] });
  await assert.rejects(() => runPgMigrations(renamed.client), /recorded as "different_name"/);

  const unknown = fakeClient({ applied: [{ version: 0, name: "unknown_migration" }] });
  await assert.rejects(() => runPgMigrations(unknown.client), /Unknown recorded migration 0/);
});

test("runPgMigrations refuses to record a baseline with missing tables", async () => {
  const { client } = fakeClient({ tables: ["app_state"] });
  await assert.rejects(() => runPgMigrations(client), /missing tables:.*users/);
});
