import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { setupPgHarness, type PgHarness } from "./pg-harness.ts";
import { hashPassword } from "../lib/password.ts";

// PostgreSQL-compatible restoration of the deleted auth/password coverage.
// The removed suite used in-memory SQLite helpers. These tests drive the real
// PostgreSQL setPassword transaction: permanent/temporary flags, targeted
// session revocation, and atomic rollback on a forced session-delete failure.

const DB = "rcims_ho_integration_test";
let harness: PgHarness;
let pg: typeof import("../lib/db-pg.ts");

const OLD_HASH = hashPassword("old-password");
const TEMP_HASH = hashPassword("temporary-password");
const PERMANENT_HASH = hashPassword("permanent-password");

async function reset(): Promise<void> {
  for (const table of ["sessions", "credential_flags", "credentials", "users"]) {
    await pg.query(`DELETE FROM ${table}`);
  }
}

async function seed(): Promise<void> {
  for (const id of ["u-1", "u-2"]) {
    await pg.query(
      `INSERT INTO users (id, name, role, active, backup_access, created_by)
       VALUES ($1, $2, 'Receptionist', true, false, 'seed')`,
      [id, id],
    );
  }
  await pg.query("INSERT INTO credentials (user_id, password_hash) VALUES ('u-1', $1)", [OLD_HASH]);
  for (const token of ["tok-1", "tok-2"]) {
    await pg.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ($1, 'u-1', NOW() + INTERVAL '1 day')", [token]);
  }
  await pg.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ('tok-3', 'u-2', NOW() + INTERVAL '1 day')");
}

async function sessionsFor(userId: string): Promise<string[]> {
  const result = await pg.query("SELECT token FROM sessions WHERE user_id = $1 ORDER BY token", [userId]);
  return (result.rows as Array<{ token: string }>).map((row) => row.token);
}

before(async () => {
  harness = await setupPgHarness(DB);
  pg = await import("../lib/db-pg.ts");
});

after(async () => {
  await harness?.cleanup();
});

test("a temporary password sets both flags, replaces the hash and revokes only that user's sessions", async () => {
  await reset();
  await seed();

  await pg.setPassword("u-1", TEMP_HASH, { temporary: true });

  const credential = await pg.getCredentialState("u-1");
  assert.equal(credential?.passwordHash, TEMP_HASH);
  assert.equal(credential?.mustChange, true);
  assert.equal(credential?.isTemporary, true);
  assert.deepEqual(await sessionsFor("u-1"), []);
  assert.deepEqual(await sessionsFor("u-2"), ["tok-3"], "unrelated sessions must survive");
});

test("setPassword is temporary by default, and a permanent change clears the flags", async () => {
  await reset();
  await seed();

  await pg.setPassword("u-1", TEMP_HASH);
  assert.equal((await pg.getCredentialState("u-1"))?.mustChange, true);

  await pg.query("INSERT INTO sessions (token, user_id, expires_at) VALUES ('tok-4', 'u-1', NOW() + INTERVAL '1 day')");
  await pg.setPassword("u-1", PERMANENT_HASH, { temporary: false });

  const credential = await pg.getCredentialState("u-1");
  assert.equal(credential?.passwordHash, PERMANENT_HASH);
  assert.equal(credential?.mustChange, false);
  assert.equal(credential?.isTemporary, false);
  assert.equal(
    (await pg.queryOne<{ count: number }>("SELECT COUNT(*)::int AS count FROM credential_flags WHERE user_id = 'u-1'"))?.count,
    0,
    "the temporary-password flag row must be removed on completion",
  );
  assert.deepEqual(await sessionsFor("u-1"), [], "completion must revoke the challenge session");
  assert.deepEqual(await sessionsFor("u-2"), ["tok-3"]);
});

test("a forced session-delete failure rolls back the hash and flag changes", async () => {
  await reset();
  await seed();

  await pg.query(`CREATE FUNCTION pg_password_boom() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'forced session delete failure'; END; $$`);
  await pg.query(`CREATE TRIGGER pg_password_boom_trigger
    BEFORE DELETE ON sessions FOR EACH ROW EXECUTE FUNCTION pg_password_boom()`);

  let error: unknown;
  try {
    await pg.setPassword("u-1", TEMP_HASH, { temporary: true });
  } catch (caught) {
    error = caught;
  } finally {
    await pg.query("DROP TRIGGER IF EXISTS pg_password_boom_trigger ON sessions");
    await pg.query("DROP FUNCTION IF EXISTS pg_password_boom()");
  }

  assert.ok(error instanceof Error, "setPassword must surface the forced database failure");
  assert.match(error.message, /forced session delete failure/);
  assert.equal((await pg.getCredentialState("u-1"))?.passwordHash, OLD_HASH, "credential hash must survive rollback");
  assert.equal((await pg.getCredentialState("u-1"))?.mustChange, false, "flag write must survive rollback");
  assert.deepEqual(await sessionsFor("u-1"), ["tok-1", "tok-2"], "all sessions must survive rollback");
});
