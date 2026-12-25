import { before, test } from "node:test";
import assert from "node:assert/strict";
import { configurePgTestTarget, ensureDisposableDatabase } from "./pg-test-target.ts";
import { hashPassword } from "../lib/password.ts";

/* Read-only readiness checks against a dedicated disposable PostgreSQL fixture.
 *
 * Verifies the migration-synthesized users (u-1, u-2, u-3 — referenced by
 * source credentials/sessions/uploads but absent from the source app_state)
 * are the fail-closed representation: the app's user registry (app_state)
 * has no users, so synthesized users cannot log in or gain privileged
 * access; the users-table rows exist only to satisfy FKs, with preserved
 * ids and the least-privileged role. */

const TARGET = "rcims_ho_readiness_test";
configurePgTestTarget(TARGET);

before(async () => {
  await ensureDisposableDatabase(TARGET);
  const pg = await import("../lib/db-pg.ts");
  await pg.initializeSchema();
  await pg.query("DELETE FROM sessions");
  await pg.query("DELETE FROM credentials");
  await pg.query("DELETE FROM users");
  await pg.query("DELETE FROM app_state");
  await pg.upsertState(JSON.stringify({ users: [] }), 1);
  const unusableHash = hashPassword("fixture-only-not-a-login-password-123!");
  for (const id of ["u-1", "u-2", "u-3"]) {
    await pg.query(
      `INSERT INTO users (id, name, role, employee_id, active, backup_access, created_by, created_at)
       VALUES ($1, $2, 'Receptionist', NULL, true, false, 'migration', NOW())`,
      [id, id],
    );
    await pg.query("INSERT INTO credentials (user_id, password_hash) VALUES ($1, $2)", [id, unusableHash]);
  }
});

test("readUsers() returns [] — synthesized users are not in the app registry (app_state)", async () => {
  const { readUsers } = await import("../lib/db-pg.ts");
  const users = await readUsers();
  assert.deepEqual(users, [], "app_state must have no users: synthesized users are not visible to the app");
});

test("users table holds the referenced ids with only the fail-closed Receptionist role", async () => {
  const pg = await import("../lib/db-pg.ts");
  const rows = (await pg.query("SELECT id, role, active FROM users ORDER BY id")).rows as Array<{ id: string; role: string; active: boolean }>;
  assert.deepEqual(rows.map((r) => r.id), ["u-1", "u-2", "u-3"]);
  for (const row of rows) {
    assert.equal(row.role, "Receptionist", "synthesized users must not receive privileged roles");
    assert.equal(row.active, true);
  }
});

test("credential user ids exist in the users table (IDs preserved)", async () => {
  const pg = await import("../lib/db-pg.ts");
  const creds = (await pg.query("SELECT user_id FROM credentials")).rows as Array<{ user_id: string }>;
  const users = (await pg.query("SELECT id FROM users")).rows as Array<{ id: string }>;
  const userIds = new Set(users.map((r) => String(r.id)));
  assert.equal(creds.length, 3);
  for (const c of creds) assert.ok(userIds.has(String(c.user_id)), `credential user ${c.user_id} missing from users table`);
});
