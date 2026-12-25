import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { isCredentialFormat } from "../lib/password.ts";
import {
  acquirePgTestRunLock,
  assertPgTestClusterIdentity,
  configurePgTestTarget,
  resetDisposableDatabase,
  type PgTestRunLock,
} from "./pg-test-target.ts";

/* PG setup-flow end-to-end tests against a disposable SCRATCH database
 * (rcims_ho_setup_test) — never the live target (real_capital_ims_test).
 *
 * The scratch DB mirrors the migrated target state: an app_state row with no
 * active users (the baseline leftover) + the migration's FK-synthesized users
 * in the users table. */

const SCRATCH = "rcims_ho_setup_test";

// Point the PG-mode modules at the scratch database BEFORE importing lib/db-pg.
// This helper validates the local cluster and strips connection overrides.
configurePgTestTarget(SCRATCH);

let runLock: PgTestRunLock;

before(async () => {
  runLock = await acquirePgTestRunLock();
  await assertPgTestClusterIdentity(SCRATCH);
  await resetDisposableDatabase(SCRATCH);
});

const logs: Array<Record<string, unknown>> = [];
const recordLog = (entry: { level: string; event: string; reason?: string; adminId?: string; branch?: string; key?: string }) => { logs.push(entry); };
const logNoop = () => {};

const resetScratch = async () => {
  const db = await import("../lib/db-pg.ts");
  await db.initializeSchema();
  await db.query("DELETE FROM users");
  await db.query("DELETE FROM credentials");
  await db.query("DELETE FROM credential_flags");
  await db.query("DELETE FROM login_limits");
  await db.query("DELETE FROM app_state");
  await db.query("DELETE FROM setup_limits");
  await db.query("DELETE FROM setup_lock");
  // Mirror an authorized first-run marker: the JSON string literal `""` plus
  // FK-synthesized users in the users table. Damaged no-user shapes must not
  // be silently accepted, so the marker is exact.
  await db.upsertState('""', 1);
  for (const id of ["u-1", "u-2", "u-3"]) {
    await db.query(
      `INSERT INTO users (id, name, role, employee_id, active, backup_access, created_by, created_at) VALUES ($1, $2, 'Receptionist', NULL, true, false, 'migration', NOW())`,
      [id, id],
    );
  }
};

const count = async (db: { query: (t: string, p?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }> }, sql: string, params?: unknown[]) =>
  Number((await db.query(sql, params)).rows[0]?.c ?? 0);

const body = (overrides: Record<string, unknown> = {}) => ({
  companyName: "Real Capital",
  fullName: "E2E Owner",
  username: "owner.e2e",
  email: "owner.e2e@example.com",
  state: JSON.stringify({ users: [{ id: "client-chosen", role: "Super Admin", active: true }] }),
  ...overrides,
});

test("setup: empty-of-users state permits first-run setup; owner identity and credentials are server-owned", async () => {
  await resetScratch();
  const db = await import("../lib/db-pg.ts");
  const password = "E2eSetupPassw0rd";
  const sessions: string[] = [];
  const limiter = await db.makePostgresSetupLimiter();

  const reply = await db.runPostgresSetup(
    body(),
    password,
    recordLog,
    async (id) => { sessions.push(id); },
    "e2e-1",
    limiter,
  );
  assert.equal(reply.status, 200, JSON.stringify(reply.body) + " LOGS: " + JSON.stringify(logs));

  const users = await db.readUsers();
  assert.equal(users.length, 1, "client-supplied users must be ignored");
  const admin = users[0];
  assert.equal(admin.role, "Super Admin");
  assert.equal(admin.active, true);
  assert.equal(admin.name, "E2E Owner");
  assert.equal(admin.username, "owner.e2e");
  assert.equal(admin.email, "owner.e2e@example.com");
  assert.notEqual(admin.id, "client-chosen", "the client cannot choose the Super Admin id");
  assert.deepEqual(sessions, [admin.id]);

  const cred = await db.queryOne<{ password_hash: string }>("SELECT password_hash FROM credentials WHERE user_id = $1", [admin.id]);
  assert.ok(cred, "setup must create the credential");
  assert.equal(isCredentialFormat(cred.password_hash), true);
  assert.equal(await db.verifyPassword(admin.id, password), true);
  assert.equal(await db.verifyPassword(admin.id, "WrongPassword"), false);

  const state = JSON.parse((await db.loadState())!.json) as { products: unknown[]; vendors: unknown[]; ledger: unknown[] };
  assert.deepEqual(state.products, [], "first run starts with an empty workspace");
  assert.deepEqual(state.vendors, []);
  assert.deepEqual(state.ledger, []);
});

test("setup: a damaged no-user state shape requires recovery instead of first-run setup", async () => {
  await resetScratch();
  const db = await import("../lib/db-pg.ts");
  await db.query("UPDATE app_state SET json = $1::jsonb WHERE id = 1", [JSON.stringify({ integration: "baseline" })]);
  const logsBefore = logs.length;
  const reply = await db.runPostgresSetup(
    body(),
    "E2eDamagedShape1",
    recordLog,
    async () => {},
    "e2e-shape",
    await db.makePostgresSetupLimiter(),
  );
  assert.equal(reply.status, 409, JSON.stringify(reply.body));
  assert.equal(reply.body.error, "Recovery required. Contact the operator.");
  assert.ok(
    logs.slice(logsBefore).some((entry) => entry.event === "setup_recovery_required" && entry.reason === "state_shape"),
    "the damaged shape must be logged as a recovery case",
  );
  assert.equal(await count(db, "SELECT COUNT(*)::int AS c FROM credentials"), 0);
  assert.equal((await db.loadState())!.json, JSON.stringify({ integration: "baseline" }));
});

test("setup: concurrent first-run setup attempts — no duplicate credentials/admins", async () => {
  await resetScratch();
  const db = await import("../lib/db-pg.ts");
  const limiter = await db.makePostgresSetupLimiter();
  const results = await Promise.all([
    db.runPostgresSetup(body(), "ConcurrentPassw0rd", logNoop, async () => {}, "e2e-2a", limiter),
    db.runPostgresSetup(body(), "ConcurrentPassw0rd", logNoop, async () => {}, "e2e-2b", limiter),
  ]);
  assert.equal(await count(db, "SELECT COUNT(*)::int AS c FROM credentials"), 1, "exactly one credential may exist: " + JSON.stringify(results));
  assert.equal((await db.readUsers()).length, 1, "exactly one application admin may exist");
  const dupes = (await db.query("SELECT id FROM users GROUP BY id HAVING COUNT(*) > 1")).rows;
  assert.equal(dupes.length, 0, "no duplicate user ids");
  assert.ok(results.some((r) => r.status === 200), "at least one concurrent setup attempt must succeed");
});

test("setup: repeated/attempted setup after success — no second admin is created", async () => {
  await resetScratch();
  const db = await import("../lib/db-pg.ts");
  const password = "E2eSetupPassw0rd";
  const limiter = await db.makePostgresSetupLimiter();

  const first = await db.runPostgresSetup(body(), password, logNoop, async () => {}, "e2e-3a", limiter);
  assert.equal(first.status, 200);
  const adminId = (await db.readUsers())[0].id;
  assert.equal(await count(db, "SELECT COUNT(*)::int AS c FROM credentials"), 1);

  // Repeated setup with the same password: login path, no new records.
  const repeated = await db.runPostgresSetup(body(), password, logNoop, async () => {}, "e2e-3b", limiter);
  assert.equal(repeated.status, 200);
  const otherIdentity = body({ companyName: "Other Co", fullName: "Other Owner", username: "other", email: "other@example.com" });
  const loginAgain = await db.runPostgresSetup(otherIdentity, password, logNoop, async () => {}, "e2e-3c", limiter);
  assert.equal(loginAgain.status, 200);

  const wrong = await db.runPostgresSetup(otherIdentity, "WrongPassword123", logNoop, async () => {}, "e2e-3d", limiter);
  assert.equal(wrong.status, 401);
  const users = await db.readUsers();
  assert.deepEqual(users.map((u) => u.id), [adminId], "no second application admin may be created");
  assert.equal(await count(db, "SELECT COUNT(*)::int AS c FROM credentials"), 1);
});

test("setup: invalid owner identity leaves no user/credential records", async () => {
  await resetScratch();
  const db = await import("../lib/db-pg.ts");
  const limiter = await db.makePostgresSetupLimiter();
  const invalid = await db.runPostgresSetup(body({ companyName: "X", email: "not-an-email" }), "E2eInvalidState1", logNoop, async () => {}, "e2e-4a", limiter);
  assert.equal(invalid.status, 400);
  assert.equal(await count(db, "SELECT COUNT(*)::int AS c FROM credentials"), 0);
  assert.equal(await count(db, "SELECT COUNT(*)::int AS c FROM app_state"), 1);
  assert.equal((await db.readUsers()).length, 0);
});

test("setup: closes permanently after the first admin — emptied state cannot reopen it", async () => {
  await resetScratch();
  const db = await import("../lib/db-pg.ts");
  const limiter = await db.makePostgresSetupLimiter();
  const first = await db.runPostgresSetup(body(), "E2eSetupPassw0rd", logNoop, async () => {}, "e2e-lock-a", limiter);
  assert.equal(first.status, 200);
  assert.equal(await count(db, "SELECT COUNT(*)::int AS c FROM setup_lock"), 1, "setup must record the lock");

  // Simulate damaged/emptied data: users, credentials and state are gone.
  await db.query("DELETE FROM sessions");
  await db.query("DELETE FROM credentials");
  await db.query("DELETE FROM users");
  await db.query("UPDATE app_state SET json = $1::jsonb WHERE id = 1", ['""']);
  const again = await db.runPostgresSetup(body({ username: "intruder", email: "intruder@example.com" }), "IntruderPassw0rd", logNoop, async () => {}, "e2e-lock-b", limiter);
  assert.equal(again.status, 409, JSON.stringify(again.body));
  assert.equal(again.body.error, "Setup is already complete. Sign in instead.");
  assert.equal(await count(db, "SELECT COUNT(*)::int AS c FROM credentials"), 0, "no new credential");
  assert.equal((await db.readUsers()).length, 0, "no new admin");

  // Only the authorized Super Admin "clear all data" reopens first-run setup.
  await db.clearAppState();
  assert.equal(await count(db, "SELECT COUNT(*)::int AS c FROM setup_lock"), 0);
});

test("setup: one-time setup code from .env is required when configured", async () => {
  const saved = { code: process.env.SETUP_CODE, env: process.env.NODE_ENV };
  const env = process.env as Record<string, string | undefined>;
  try {
    await resetScratch();
    const db = await import("../lib/db-pg.ts");
    const limiter = await db.makePostgresSetupLimiter();
    env.SETUP_CODE = "correct-setup-code-123";

    const missing = await db.runPostgresSetup(body(), "E2eSetupPassw0rd", logNoop, async () => {}, "e2e-code-a", limiter);
    assert.equal(missing.status, 403, JSON.stringify(missing.body));
    assert.equal(missing.body.error, "Wrong setup code.");
    const wrong = await db.runPostgresSetup(body({ setupCode: "correct-setup-code-124" }), "E2eSetupPassw0rd", logNoop, async () => {}, "e2e-code-b", limiter);
    assert.equal(wrong.status, 403);
    assert.equal(await count(db, "SELECT COUNT(*)::int AS c FROM credentials"), 0, "a wrong code creates nothing");
    assert.equal((await db.readUsers()).length, 0);
    assert.ok(!JSON.stringify(wrong.body).includes("correct-setup-code"), "the code is never echoed");

    const ok = await db.runPostgresSetup(body({ setupCode: " correct-setup-code-123 " }), "E2eSetupPassw0rd", logNoop, async () => {}, "e2e-code-c", limiter);
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal((await db.readUsers()).length, 1);

    // Production without a configured code keeps setup locked.
    await resetScratch();
    delete env.SETUP_CODE;
    env.NODE_ENV = "production";
    const locked = await db.runPostgresSetup(body(), "E2eSetupPassw0rd", logNoop, async () => {}, "e2e-code-d", limiter);
    assert.equal(locked.status, 503, JSON.stringify(locked.body));
    assert.match(String(locked.body.error), /SETUP_CODE/);
    assert.equal(await count(db, "SELECT COUNT(*)::int AS c FROM credentials"), 0);
  } finally {
    if (saved.code === undefined) delete env.SETUP_CODE; else env.SETUP_CODE = saved.code;
    if (saved.env === undefined) delete env.NODE_ENV; else env.NODE_ENV = saved.env;
  }
});

after(async () => {
  const db = await import("../lib/db-pg.ts");
  await db.closePool(); // release scratch connections before resetting the DB
  await resetDisposableDatabase(SCRATCH);
  await runLock?.release();
});
