import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { setupPgHarness, type PgHarness } from "./pg-harness.ts";

let harness: PgHarness;
let pg: typeof import("../lib/db-pg.ts");

const MAX_FAILS = 5;
const LOCK_MS = 10 * 60 * 1000;
const TTL_MS = 30 * 60 * 1000;

function keyFor(identifier: string): string {
  return crypto.createHash("sha256").update(identifier).digest("hex");
}

before(async () => {
  harness = await setupPgHarness("rcims_ho_integration_test");
  pg = await import("../lib/db-pg.ts");
});

after(async () => {
  await harness?.cleanup();
});

test("concurrent failures increment the shared PostgreSQL counter atomically", async () => {
  await pg.query("DELETE FROM login_limits");
  const key = keyFor("concurrent-attacker");
  const now = Date.now();
  const results = await Promise.all(
    Array.from({ length: 5 }, () => pg.incrementLoginLimit(key, now, MAX_FAILS, LOCK_MS, TTL_MS)),
  );

  assert.equal(results.filter((r) => r.lockedUntil > now).length, 1, "the attempt reaching the threshold locks immediately");
  const row = await pg.queryOne<{ fails: number; locked_until: number }>("SELECT fails, locked_until FROM login_limits");
  assert.equal(Number(row?.fails), 5, "no concurrent attempt may lose an increment");
  assert.ok(Number(row?.locked_until) > now, "the threshold writes an active lock");
});

test("expired idle counters restart at one instead of inheriting old failures", async () => {
  await pg.query("DELETE FROM login_limits");
  const key = keyFor("idle-attacker");
  const now = Date.now();
  await pg.query(
    "INSERT INTO login_limits (key, fails, locked_until, seen_at) VALUES ($1, 4, 0, $2)",
    [key, now - TTL_MS - 1000],
  );

  const result = await pg.incrementLoginLimit(key, now, MAX_FAILS, LOCK_MS, TTL_MS);
  assert.deepEqual(result, { fails: 1, lockedUntil: 0 });
});
