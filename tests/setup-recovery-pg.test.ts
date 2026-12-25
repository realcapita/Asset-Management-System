import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { setupPgHarness, type PgHarness } from "./pg-harness.ts";
import { hashPassword, isCredentialFormat } from "../lib/password.ts";
import { runSetup, type SetupLogEntry } from "../lib/setup.ts";
import type { SetupBody } from "../lib/setup.ts";

// PostgreSQL-compatible restoration of the deleted setup Case B/C/D coverage.
// These tests use the real disposable PostgreSQL setup executor. Legacy
// "damaged-state with orphan credentials" cases from SQLite are deliberately
// not reproduced: PostgreSQL's migration-created FK-only credentials must not
// block first-run setup.

const DB = "rcims_ho_setup_test";
const PASSWORD = "RecoveryPassw0rd!";

let harness: PgHarness;
let pg: typeof import("../lib/db-pg.ts");

type LogEntry = SetupLogEntry & { reason?: string };
type LimiterCalls = { failures: string[]; successes: string[] };

type AdminSeed = {
  id: string;
  role: "Super Admin" | "Sub Admin" | "Manager" | "Receptionist";
  active: boolean;
  credential?: string;
  createdBy?: string;
};

function body(overrides: Partial<SetupBody> = {}): SetupBody {
  return {
    companyName: "Real Capital",
    fullName: "Owner Name",
    username: "owner",
    email: "owner@example.com",
    state: JSON.stringify({ users: [{ id: "client-chosen", role: "Super Admin", active: true }] }),
    ...overrides,
  };
}

function makeLimiter(): { limiter: import("../lib/setup-limit.ts").AsyncSetupLimiter; calls: LimiterCalls } {
  const calls: LimiterCalls = { failures: [], successes: [] };
  return {
    calls,
    limiter: {
      async check() { return { allowed: true }; },
      async failure(key) { calls.failures.push(key); },
      async success(key) { calls.successes.push(key); },
    },
  };
}

async function reset(): Promise<void> {
  // Delete in FK-safe order. All names are schema-owned tables in the disposable DB.
  for (const table of [
    "sessions", "credential_flags", "credentials", "login_limits", "setup_limits",
    "uploaded_files", "receipts", "issues", "users", "app_state", "setup_lock",
  ]) {
    await pg.query(`DELETE FROM ${table}`);
  }
}

async function seedAdmins(admins: AdminSeed[]): Promise<void> {
  for (const admin of admins) {
    await pg.query(
      `INSERT INTO users (id, name, role, active, backup_access, created_by, created_at)
       VALUES ($1, $2, $3, $4, false, $5, NOW())`,
      [admin.id, admin.id, admin.role, admin.active, admin.createdBy ?? "seed"],
    );
    if (admin.credential !== undefined) {
      await pg.query("INSERT INTO credentials (user_id, password_hash) VALUES ($1, $2)", [admin.id, admin.credential]);
    }
  }
}

async function seedState(value: unknown, version: number): Promise<void> {
  await pg.query(
    "INSERT INTO app_state (id, json, version, updated_at) VALUES (1, $1::jsonb, $2, NOW())",
    [JSON.stringify(value), version],
  );
}

async function stateSnapshot(): Promise<{ json: unknown; version: number }> {
  const row = await pg.queryOne<{ json: unknown; version: number }>("SELECT json, version FROM app_state WHERE id = 1");
  assert.ok(row, "the disposable fixture must retain one app_state row");
  return { json: row.json, version: Number(row.version) };
}

async function count(table: "users" | "credentials" | "sessions"): Promise<number> {
  const row = await pg.queryOne<{ count: number }>(`SELECT COUNT(*)::int AS count FROM ${table}`);
  return Number(row?.count ?? 0);
}

before(async () => {
  harness = await setupPgHarness(DB);
  pg = await import("../lib/db-pg.ts");
});

after(async () => {
  await harness?.cleanup();
});

test("the SQLite setup service is retired and fails closed", async () => {
  const reply = await runSetup(null, {} as never, () => {}, async () => {}, body(), "legacy-key");
  assert.equal(reply.status, 503);
  assert.match(String(reply.body.error), /no longer supported/i);
});

test("Case B: an authorized-clear marker allows setup and increments the version", async () => {
  await reset();
  await seedState("", 7);
  const logs: LogEntry[] = [];
  const sessions: string[] = [];
  const { limiter, calls } = makeLimiter();

  const reply = await pg.runPostgresSetup(body(), PASSWORD, (entry) => logs.push(entry), async (id) => {
    sessions.push(id);
  }, "case-b", limiter);

  assert.equal(reply.status, 200, JSON.stringify(reply.body) + " logs=" + JSON.stringify(logs));
  const snapshot = await stateSnapshot();
  assert.equal(snapshot.version, 8, "authorized-clear setup must increment, never reset to 1");
  assert.equal(await count("credentials"), 1);
  assert.equal(sessions.length, 1);
  const credential = await pg.queryOne<{ password_hash: string }>("SELECT password_hash FROM credentials");
  assert.equal(isCredentialFormat(credential?.password_hash ?? ""), true);
  assert.deepEqual(calls.successes, ["case-b"]);
  assert.ok(logs.some((entry) => entry.event === "setup_success" && entry.branch === "created"));
});

test("Case B: a marker with a real credential remains locked for recovery", async () => {
  await reset();
  await seedState("", 7);
  await seedAdmins([{ id: "u-9", role: "Receptionist", active: true, credential: hashPassword(PASSWORD) }]);
  const logs: LogEntry[] = [];
  const sessions: string[] = [];
  const { limiter, calls } = makeLimiter();

  const reply = await pg.runPostgresSetup(body(), PASSWORD, (entry) => logs.push(entry), async (id) => {
    sessions.push(id);
  }, "case-b-locked", limiter);

  assert.equal(reply.status, 409);
  assert.equal(reply.body.error, "Recovery required. Contact the operator.");
  assert.equal(await count("credentials"), 1, "no second credential may be created");
  assert.deepEqual(sessions, []);
  const snapshot = await stateSnapshot();
  assert.deepEqual(snapshot.json, "");
  assert.equal(snapshot.version, 7);
  assert.deepEqual(calls.failures, []);
  assert.ok(logs.some((entry) => entry.event === "setup_recovery_required" && entry.reason === "credential"));
});

test("first-run setup refuses a surviving non-migration credential when no clear marker exists", async () => {
  await reset();
  await seedAdmins([{ id: "u-orphan", role: "Receptionist", active: true, credential: hashPassword(PASSWORD) }]);
  const logs: LogEntry[] = [];
  const sessions: string[] = [];
  const { limiter, calls } = makeLimiter();

  const reply = await pg.runPostgresSetup(body(), PASSWORD, (entry) => logs.push(entry), async (id) => {
    sessions.push(id);
  }, "orphan-credential", limiter);

  assert.equal(reply.status, 409, JSON.stringify(reply.body) + " logs=" + JSON.stringify(logs));
  assert.equal(reply.body.error, "Recovery required. Contact the operator.");
  assert.equal(await count("credentials"), 1, "no second credential may be created");
  assert.deepEqual(sessions, []);
  assert.equal(await count("users"), 1);
  assert.equal(await pg.queryOne("SELECT 1 FROM app_state WHERE id = 1"), null);
  assert.deepEqual(calls.failures, []);
  assert.deepEqual(calls.successes, []);
  assert.ok(logs.some((entry) => entry.event === "setup_recovery_required" && entry.reason === "credential"));
});

test("an authorized-clear marker permits setup with migration FK-only placeholder credentials", async () => {
  await reset();
  await seedState("", 9);
  await seedAdmins([{
    id: "u-migration",
    role: "Receptionist",
    active: true,
    credential: "salt:placeholder",
    createdBy: "migration",
  }]);
  const logs: LogEntry[] = [];
  const sessions: string[] = [];
  const { limiter, calls } = makeLimiter();

  const reply = await pg.runPostgresSetup(body(), PASSWORD, (entry) => logs.push(entry), async (id) => {
    sessions.push(id);
  }, "case-b-migration", limiter);

  assert.equal(reply.status, 200, JSON.stringify(reply.body) + " logs=" + JSON.stringify(logs));
  assert.equal((await stateSnapshot()).version, 10);
  assert.equal(await count("credentials"), 2, "the migration placeholder remains in the users table");
  assert.equal(sessions.length, 1);
  assert.deepEqual(calls.successes, ["case-b-migration"]);
  assert.ok(logs.some((entry) => entry.event === "setup_success" && entry.branch === "created"));
});

test("inconsistent non-object state with a real credential requires recovery", async () => {
  await reset();
  await seedState({ unexpected: true }, 2);
  await seedAdmins([{ id: "u-orphan", role: "Receptionist", active: false, credential: hashPassword(PASSWORD) }]);
  const { limiter } = makeLimiter();

  const reply = await pg.runPostgresSetup(body(), PASSWORD, () => {}, async () => {}, "invalid-state-credential", limiter);

  assert.equal(reply.status, 409);
  assert.equal((await stateSnapshot()).version, 2);
  assert.equal(await count("credentials"), 1);
});

test("inconsistent state without any credential still requires recovery", async () => {
  await reset();
  await seedState({ unexpected: true }, 2);
  const logs: LogEntry[] = [];
  const sessions: string[] = [];
  const { limiter, calls } = makeLimiter();

  const reply = await pg.runPostgresSetup(body(), PASSWORD, (entry) => logs.push(entry), async (id) => {
    sessions.push(id);
  }, "invalid-state-no-credential", limiter);

  assert.equal(reply.status, 409, JSON.stringify(reply.body) + " logs=" + JSON.stringify(logs));
  assert.equal(reply.body.error, "Recovery required. Contact the operator.");
  assert.deepEqual(await stateSnapshot(), { json: { unexpected: true }, version: 2 });
  assert.equal(await count("users"), 0);
  assert.equal(await count("credentials"), 0);
  assert.deepEqual(sessions, []);
  assert.deepEqual(calls.successes, []);
  assert.ok(logs.some((entry) => entry.reason === "state_shape"));
});

test("Case C: the persisted Super Admin authenticates without rewriting state", async () => {
  await reset();
  const state = { users: [
    { id: "u-1", name: "Persisted Admin", role: "Super Admin", active: true },
    { id: "u-2", name: "Persisted User", role: "Receptionist", active: true },
  ] };
  await seedState(state, 4);
  await seedAdmins([{ id: "u-1", role: "Super Admin", active: true, credential: hashPassword(PASSWORD) }]);
  const logs: LogEntry[] = [];
  const sessions: string[] = [];
  const { limiter, calls } = makeLimiter();

  const reply = await pg.runPostgresSetup(body(), PASSWORD, (entry) => logs.push(entry), async (id) => {
    sessions.push(id);
  }, "case-c-login", limiter);

  assert.equal(reply.status, 200, JSON.stringify(reply.body) + " logs=" + JSON.stringify(logs));
  const snapshot = await stateSnapshot();
  assert.equal(snapshot.version, 4, "login must not change the state version");
  assert.deepEqual(snapshot.json, state, "client state must never overwrite persisted state");
  assert.equal(await count("credentials"), 1);
  assert.deepEqual(sessions, ["u-1"]);
  assert.deepEqual(calls.successes, ["case-c-login"]);
  assert.ok(logs.some((entry) => entry.event === "setup_success" && entry.branch === "login"));
});

test("Case C: a wrong password records exactly one failure and opens no session", async () => {
  await reset();
  const state = { users: [{ id: "u-1", name: "Admin", role: "Super Admin", active: true }] };
  await seedState(state, 3);
  await seedAdmins([{ id: "u-1", role: "Super Admin", active: true, credential: hashPassword(PASSWORD) }]);
  const sessions: string[] = [];
  const { limiter, calls } = makeLimiter();

  const reply = await pg.runPostgresSetup(body(), "WrongPassword-123", () => {}, async (id) => {
    sessions.push(id);
  }, "case-c-wrong", limiter);

  assert.equal(reply.status, 401);
  assert.deepEqual(calls.failures, ["case-c-wrong"], "one failed password must increment the limiter once");
  assert.deepEqual(calls.successes, []);
  assert.deepEqual(sessions, []);
  assert.equal((await stateSnapshot()).version, 3);
});

test("Case C: missing or malformed Super Admin credentials require recovery, not a password failure", async () => {
  for (const credential of [undefined, "salt:zz"]) {
    await reset();
    const state = { users: [{ id: "u-1", name: "Admin", role: "Super Admin", active: true }] };
    await seedState(state, 2);
    await seedAdmins([{ id: "u-1", role: "Super Admin", active: true, credential }]);
    const logs: LogEntry[] = [];
    const { limiter, calls } = makeLimiter();

    const reply = await pg.runPostgresSetup(body(), PASSWORD, (entry) => logs.push(entry), async () => {}, "case-c-cred", limiter);

    assert.equal(reply.status, 409);
    assert.deepEqual(calls.failures, [], "recovery-required must not count as a password failure");
    assert.ok(logs.some((entry) => entry.event === "setup_recovery_required" && entry.reason === "credential"));
  }
});

test("Case C: active non-admin users or multiple Super Admins require recovery", async () => {
  const fixtures = [
    {
      users: [
        { id: "u-1", name: "Manager", role: "Manager", active: true },
        { id: "u-2", name: "User", role: "Receptionist", active: true },
      ],
      admins: [
        { id: "u-1", role: "Manager" as const, active: true },
        { id: "u-2", role: "Receptionist" as const, active: true },
      ],
    },
    {
      users: [
        { id: "u-1", name: "Admin One", role: "Super Admin", active: true },
        { id: "u-2", name: "Admin Two", role: "Super Admin", active: true },
      ],
      admins: [
        { id: "u-1", role: "Super Admin" as const, active: true, credential: hashPassword(PASSWORD) },
        { id: "u-2", role: "Super Admin" as const, active: true, credential: hashPassword(PASSWORD) },
      ],
    },
  ];

  for (const fixture of fixtures) {
    await reset();
    await seedState({ users: fixture.users }, 5);
    await seedAdmins(fixture.admins);
    const logs: LogEntry[] = [];
    const sessions: string[] = [];
    const { limiter, calls } = makeLimiter();

    const reply = await pg.runPostgresSetup(body(), PASSWORD, (entry) => logs.push(entry), async (id) => {
      sessions.push(id);
    }, "case-c-sa-count", limiter);

    assert.equal(reply.status, 409);
    assert.equal((await stateSnapshot()).version, 5, "recovery must not mutate application state");
    assert.deepEqual(sessions, []);
    assert.deepEqual(calls.failures, []);
    assert.ok(logs.some((entry) => entry.event === "setup_recovery_required" && entry.reason === "sa_count"));
  }
});

test("a session failure after commit is safely retried with the same password", async () => {
  await reset();
  const logs: LogEntry[] = [];
  const { limiter } = makeLimiter();
  let failNextSession = true;
  const startSession = async () => {
    if (failNextSession) {
      failNextSession = false;
      throw new Error("cookie write failed");
    }
  };

  const first = await pg.runPostgresSetup(body(), PASSWORD, (entry) => logs.push(entry), startSession, "session-fail", limiter);
  assert.equal(first.status, 500);
  assert.equal(first.body.error, "Session creation failed. Retry with the same password.");
  assert.equal(await count("credentials"), 1, "the committed credential must survive a session failure");
  assert.equal((await stateSnapshot()).version, 1);

  const retry = await pg.runPostgresSetup(body(), PASSWORD, (entry) => logs.push(entry), startSession, "session-retry", limiter);
  assert.equal(retry.status, 200);
  assert.equal(await count("credentials"), 1, "retry must authenticate, not create a second owner");
  assert.equal((await stateSnapshot()).version, 1, "retry must not reset the version");
});

test("concurrent first-run setup requests create exactly one owner", async () => {
  await reset();
  const logsA: LogEntry[] = [];
  const logsB: LogEntry[] = [];
  const run = (key: string, logs: LogEntry[]) => pg.runPostgresSetup(
    body(), PASSWORD, (entry) => logs.push(entry), async () => {}, key, makeLimiter().limiter,
  );

  const replies = await Promise.all([
    run("concurrent-a", logsA),
    run("concurrent-b", logsB),
  ]);

  const created = [...logsA, ...logsB].filter((entry) => entry.event === "setup_success" && entry.branch === "created");
  assert.equal(created.length, 1, "only one request may claim the workspace");
  assert.ok(replies.every((reply) => reply.status === 200 || reply.status === 409), JSON.stringify(replies));
  assert.equal(await count("credentials"), 1, "concurrent setup must not create two credentials");
  assert.equal(await count("users"), 1, "concurrent setup must not create two owners");
  assert.equal((await stateSnapshot()).version, 1, "a duplicate request must not rewrite the persisted state");
});

test("a forced transaction failure leaves no state, user or credential behind", async () => {
  await reset();
  await pg.query(`CREATE FUNCTION pg_setup_boom() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'forced setup credential failure'; END; $$`);
  await pg.query(`CREATE TRIGGER pg_setup_boom_trigger
    BEFORE INSERT ON credentials FOR EACH ROW EXECUTE FUNCTION pg_setup_boom()`);

  let reply: Awaited<ReturnType<typeof pg.runPostgresSetup>> | undefined;
  try {
    reply = await pg.runPostgresSetup(body(), PASSWORD, () => {}, async () => {}, "tx-failure", makeLimiter().limiter);
  } finally {
    await pg.query("DROP TRIGGER IF EXISTS pg_setup_boom_trigger ON credentials");
    await pg.query("DROP FUNCTION IF EXISTS pg_setup_boom()");
  }

  assert.equal(reply?.status, 500);
  assert.equal(await pg.queryOne("SELECT 1 FROM app_state WHERE id = 1"), null, "state insert must roll back");
  assert.equal(await count("users"), 0, "user insert must roll back");
  assert.equal(await count("credentials"), 0, "credential insert must roll back");
});
