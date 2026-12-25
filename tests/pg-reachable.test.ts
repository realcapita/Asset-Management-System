import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { pgReachable, skipUnlessPg } from "./pg-reachable.ts";
import { restoreEnv, snapshotEnv } from "./test-target-guard.ts";

// Restore the deleted PG-target runtime guard coverage in a PostgreSQL-safe
// form. No protected or unknown database is contacted: a fail-closed helper
// must reject the target before opening a connection.

const ENV_KEYS = [
  "DATABASE_URL", "PGDATABASE", "PGHOST", "PGPORT", "PGUSER", "PGPASSWORD",
  "PGSSLMODE", "PGSSL_REJECT_UNAUTHORIZED", "PGPOOL_MAX",
];

let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = snapshotEnv(ENV_KEYS);
  for (const key of ENV_KEYS) delete process.env[key];
});

afterEach(async () => {
  restoreEnv(saved);
  // A successful guard-check test may have created a lazy pool; release it.
  try {
    const pg = await import("../lib/db-pg.ts");
    await pg.closePool();
  } catch {}
});

function fakeContext(): { skipped: string[]; context: { skip: (reason?: string) => void } } {
  const skipped: string[] = [];
  return {
    skipped,
    context: { skip: (reason = "") => { skipped.push(reason); } },
  };
}

test("pgReachable refuses a protected database without connecting", async () => {
  process.env.DATABASE_URL = "postgresql://user:pass@localhost:5432/real_capital_ims_handover";
  assert.equal(await pgReachable(), false);
});

test("pgReachable refuses an unknown database without connecting", async () => {
  process.env.DATABASE_URL = "postgresql://user:pass@localhost:5432/company_production";
  assert.equal(await pgReachable(), false);
});

test("pgReachable refuses a missing target without connecting", async () => {
  assert.equal(await pgReachable(), false);
});

test("pgReachable returns false for an approved target that cannot connect", async () => {
  process.env.DATABASE_URL = "postgresql://user:pass@127.0.0.1:1/rcims_ho_integration_test";
  assert.equal(await pgReachable(), false);
});

test("skipUnlessPg skips protected and unreachable targets and only proceeds when reachable", async () => {
  const protectedCtx = fakeContext();
  process.env.DATABASE_URL = "postgresql://user:pass@localhost:5432/real_capital_ims_dev";
  assert.equal(await skipUnlessPg(protectedCtx.context as never), false);
  assert.equal(protectedCtx.skipped.length, 1);
  assert.match(protectedCtx.skipped[0], /approved disposable database/);

  const unreachableCtx = fakeContext();
  process.env.DATABASE_URL = "postgresql://user:pass@127.0.0.1:1/rcims_ho_integration_test";
  assert.equal(await skipUnlessPg(unreachableCtx.context as never), false);
  assert.equal(unreachableCtx.skipped.length, 1);
  assert.match(unreachableCtx.skipped[0], /unreachable or not an approved disposable database/);
});
