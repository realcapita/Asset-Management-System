import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { setupPgHarness, type PgHarness } from "./pg-harness.ts";
import {
  ensureSetupLimits,
  makeLimiter,
  MAX_FAILS,
  MAX_PER_MIN,
  SetupLimiterError,
  WINDOW_MS,
  LOCK_MS,
} from "../lib/setup-limit.ts";

// PostgreSQL-compatible restoration of the deleted setup-limit coverage.
// The old tests drove an in-memory SQLite limiter; these exercise the real
// PostgreSQL limiter against a dedicated disposable scratch database, including
// its locking, window reset and fail-closed legacy stubs.

const DB = "rcims_ho_setup_test";
let harness: PgHarness;
let pg: typeof import("../lib/db-pg.ts");

type LimitRow = {
  key: string;
  fails: number;
  locked_until: Date | null;
  window_start: Date | null;
  requests: number;
};

async function rowFor(key: string): Promise<LimitRow | undefined> {
  const result = await pg.query(
    "SELECT key, fails, locked_until, window_start, requests FROM setup_limits WHERE key=$1",
    [key],
  );
  return (result.rows as LimitRow[])[0];
}

before(async () => {
  harness = await setupPgHarness(DB);
  pg = await import("../lib/db-pg.ts");
});

after(async () => {
  await harness?.cleanup();
});

test("limiter contracts pin the protective constants", () => {
  assert.equal(MAX_PER_MIN, 10);
  assert.equal(MAX_FAILS, 5);
  assert.equal(WINDOW_MS, 60_000);
  assert.equal(LOCK_MS, 600_000);
});

test("removed SQLite limiter constructors fail closed", () => {
  const isRetired = (error: unknown) =>
    error instanceof SetupLimiterError && /no longer supported/i.test(error.message);
  assert.throws(() => ensureSetupLimits({}), isRetired);
  assert.throws(() => makeLimiter({}), isRetired);
});

test("the request window allows exactly ten checks then blocks the eleventh", async () => {
  const limiter = await pg.makePostgresSetupLimiter();
  const key = "pg-window-key";
  const results: boolean[] = [];
  for (let i = 0; i < MAX_PER_MIN; i++) results.push((await limiter.check(key)).allowed);

  assert.deepEqual(results, Array(MAX_PER_MIN).fill(true));
  assert.equal((await limiter.check(key)).allowed, false, "the next request in the window must be blocked");

  const row = await rowFor(key);
  assert.equal(row?.fails, 0);
  assert.equal(row?.requests, MAX_PER_MIN);
});

test("the request window slides after sixty seconds", async () => {
  const limiter = await pg.makePostgresSetupLimiter();
  const key = "pg-window-slide-key";
  for (let i = 0; i < MAX_PER_MIN; i++) assert.equal((await limiter.check(key)).allowed, true);
  assert.equal((await limiter.check(key)).allowed, false);

  await pg.query("UPDATE setup_limits SET window_start=NOW()-INTERVAL '61 seconds' WHERE key=$1", [key]);
  assert.equal((await limiter.check(key)).allowed, true, "an expired window must admit the next request");

  const row = await rowFor(key);
  assert.equal(row?.requests, 1);
});

test("five recorded failures lock the key until the lock expires", async () => {
  const limiter = await pg.makePostgresSetupLimiter();
  const key = "pg-failure-lock-key";
  for (let i = 0; i < MAX_FAILS; i++) await limiter.failure(key);

  const locked = await rowFor(key);
  assert.equal(locked?.fails, MAX_FAILS);
  assert.ok(locked?.locked_until && locked.locked_until.getTime() > Date.now());
  assert.equal((await limiter.check(key)).allowed, false);

  await pg.query("UPDATE setup_limits SET locked_until=NOW()-INTERVAL '1 second' WHERE key=$1", [key]);
  assert.equal((await limiter.check(key)).allowed, true, "an expired lock must be cleared by check()");

  const recovered = await rowFor(key);
  assert.equal(recovered?.fails, 0, "lock expiry must reset the failure count");
  assert.equal(recovered?.locked_until, null);
  assert.equal(recovered?.requests, 1);
});

test("failure state and request windows are isolated per key", async () => {
  const limiter = await pg.makePostgresSetupLimiter();
  await limiter.failure("pg-isolated-key-a");
  assert.equal((await limiter.check("pg-isolated-key-a")).allowed, true);

  assert.equal((await limiter.check("pg-isolated-key-b")).allowed, true);
  assert.equal((await rowFor("pg-isolated-key-b"))?.fails, 0);
});

test("success removes all persistent limiter state for the key", async () => {
  const limiter = await pg.makePostgresSetupLimiter();
  const key = "pg-success-reset-key";
  await limiter.failure(key);
  for (let i = 0; i < MAX_PER_MIN; i++) await limiter.check(key);
  assert.equal((await limiter.check(key)).allowed, false);

  await limiter.success(key);
  assert.equal(await rowFor(key), undefined, "success must delete the entire limiter row");
  assert.equal((await limiter.check(key)).allowed, true);
});

test("concurrent checks cannot exceed the ten-request window", async () => {
  const limiter = await pg.makePostgresSetupLimiter();
  const key = "pg-concurrent-key";
  const results = await Promise.all(
    Array.from({ length: MAX_PER_MIN * 2 }, () => limiter.check(key).then((r) => r.allowed)),
  );

  assert.equal(results.filter(Boolean).length, MAX_PER_MIN);
  assert.equal(results.filter((allowed) => !allowed).length, MAX_PER_MIN);
  assert.equal((await rowFor(key))?.requests, MAX_PER_MIN);
});
