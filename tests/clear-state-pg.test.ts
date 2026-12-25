import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { setupPgHarness, type PgHarness } from "./pg-harness.ts";

// PostgreSQL-compatible restoration of the deleted clear-state coverage.
// The old suite used in-memory SQLite and source-string assertions. This suite
// exercises the real transactional clearAppState() against a disposable PG DB,
// including full rollback when the marker write fails.

const DB = "rcims_ho_integration_test";
let harness: PgHarness;
let pg: typeof import("../lib/db-pg.ts");

async function count(table: string): Promise<number> {
  const row = await pg.queryOne<{ count: number }>(`SELECT COUNT(*)::int AS count FROM ${table}`);
  return Number(row?.count ?? 0);
}

async function reset(): Promise<void> {
  for (const table of [
    "sessions", "credential_flags", "credentials", "login_limits", "setup_limits",
    "uploaded_files", "products", "users", "app_state", "settings",
  ]) {
    await pg.query(`DELETE FROM ${table}`);
  }
}

async function seed(): Promise<void> {
  await pg.query(
    `INSERT INTO users (id, name, role, active, backup_access, created_by)
     VALUES ('u-1', 'Owner', 'Super Admin', true, true, 'seed')`,
  );
  await pg.query("INSERT INTO credentials (user_id, password_hash) VALUES ('u-1', 'salt:hash')");
  await pg.query("INSERT INTO credential_flags (user_id, must_change, is_temporary) VALUES ('u-1', true, true)");
  await pg.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ('tok-1', 'u-1', NOW() + INTERVAL '1 day')");
  await pg.query("INSERT INTO login_limits (key, fails, locked_until, seen_at) VALUES ('u-1', 3, 0, 1)");
  await pg.query(
    `INSERT INTO uploaded_files (id, original_name, stored_name, mime_type, size, uploaded_by)
     VALUES ('f1', 'a.png', 'stored-a.png', 'image/png', 1, 'u-1')`,
  );
  await pg.query(
    `INSERT INTO products (id, code, name, category, base_unit)
     VALUES ('p1', 'P-1', 'Paper', 'Stationery', 'Ream')`,
  );
  await pg.query(
    "INSERT INTO app_state (id, json, version, updated_at) VALUES (1, $1::jsonb, 7, NOW())",
    [JSON.stringify({ users: [{ id: "u-1", active: true }] })],
  );
  await pg.query(
    `INSERT INTO settings (id, approvals_receipt, approvals_issue, approvals_adjustment,
                           approvals_vendor_return, approvals_user_deactivate,
                           dead_stock_days, backup_reminder_days, last_backup_at)
     VALUES (1, true, false, false, false, false, 10, 2, NOW())`,
  );
}

async function snapshotCounts(): Promise<Record<string, number>> {
  const result: Record<string, number> = {};
  for (const table of [
    "app_state", "credentials", "sessions", "uploaded_files", "login_limits",
    "credential_flags", "users", "products", "settings",
  ]) {
    result[table] = await count(table);
  }
  return result;
}

before(async () => {
  harness = await setupPgHarness(DB);
  pg = await import("../lib/db-pg.ts");
});

after(async () => {
  await harness?.cleanup();
});

test("clearAppState deletes all operational data and restores the authorized-empty marker", async () => {
  await reset();
  await seed();

  await pg.clearAppState();

  assert.deepEqual(await snapshotCounts(), {
    app_state: 1,
    credentials: 0,
    sessions: 0,
    uploaded_files: 0,
    login_limits: 0,
    credential_flags: 0,
    users: 0,
    products: 0,
    settings: 1,
  });
  const state = await pg.queryOne<{ json: unknown; version: number }>("SELECT json, version FROM app_state WHERE id = 1");
  assert.equal(state?.json, "", "cleared marker must be the empty JSON string used by setup Case B");
  assert.equal(Number(state?.version), 1, "the marker restarts at version 1");

  const settings = await pg.queryOne<Record<string, unknown>>(
    `SELECT approvals_receipt, approvals_issue, approvals_adjustment, approvals_vendor_return,
            approvals_user_deactivate, dead_stock_days, backup_reminder_days, last_backup_at
       FROM settings WHERE id = 1`,
  );
  assert.deepEqual(settings, {
    approvals_receipt: false,
    approvals_issue: true,
    approvals_adjustment: true,
    approvals_vendor_return: true,
    approvals_user_deactivate: true,
    dead_stock_days: 60,
    backup_reminder_days: 7,
    last_backup_at: null,
  });
});

test("clearAppState rolls back every delete when the marker write fails", async () => {
  await reset();
  await seed();
  const before = await snapshotCounts();

  await pg.query(`CREATE FUNCTION pg_clear_state_boom() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'forced marker failure'; END; $$`);
  await pg.query(`CREATE TRIGGER pg_clear_state_boom_trigger
    BEFORE INSERT ON app_state FOR EACH ROW EXECUTE FUNCTION pg_clear_state_boom()`);

  let error: unknown;
  try {
    await pg.clearAppState();
  } catch (caught) {
    error = caught;
  } finally {
    await pg.query("DROP TRIGGER IF EXISTS pg_clear_state_boom_trigger ON app_state");
    await pg.query("DROP FUNCTION IF EXISTS pg_clear_state_boom()");
  }

  assert.ok(error instanceof Error, "clearAppState must surface the forced database failure");
  assert.match(error.message, /forced marker failure/);
  assert.deepEqual(await snapshotCounts(), before, "all deletes must roll back atomically");

  const state = await pg.queryOne<{ json: unknown; version: number }>("SELECT json, version FROM app_state WHERE id = 1");
  assert.deepEqual(state?.json, { users: [{ id: "u-1", active: true }] });
  assert.equal(Number(state?.version), 7);
});
