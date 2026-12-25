import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { seedDb } from "../lib/inventory-ops.ts";
import { setupPgHarness, type PgHarness } from "./pg-harness.ts";

let harness: PgHarness;
let saveState: typeof import("../lib/db-pg.ts").saveState;
let loadState: typeof import("../lib/db-pg.ts").loadState;
let query: typeof import("../lib/db-pg.ts").query;

before(async () => {
  harness = await setupPgHarness("rcims_ho_integration_test");
  const pg = await import("../lib/db-pg.ts");
  saveState = pg.saveState;
  loadState = pg.loadState;
  query = pg.query;
});

/* ─────────────────────────────────────────────
   CAS / Version Conflict Handling
   ───────────────────────────────────────────── */

function freshDbState(): string {
  return JSON.stringify(seedDb());
}

async function resetState(version = 1): Promise<void> {
  const now = new Date().toISOString();
  await query("DELETE FROM app_state WHERE id = 1");
  await query("INSERT INTO app_state (id, json, version, updated_at) VALUES (1, $1, $2, $3)", [freshDbState(), version, now]);
}

test("saveState succeeds with matching version", async () => {
  await resetState(1);
  const result = await saveState(freshDbState(), 1);
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.version, 2);
  const loaded = await loadState();
  assert.ok(loaded);
  assert.equal(loaded.version, 2);
});

test("saveState returns 409 conflict with stale version", async () => {
  await resetState(1);
  await saveState(freshDbState(), 1);
  const result = await saveState(freshDbState(), 1);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.version, 2);
    assert.ok(result.state);
    assert.ok(JSON.parse(result.state));
  }
});

test("saveState with no existing row and null expectedVersion creates v1", async () => {
  await query("DELETE FROM app_state WHERE id = 1");
  const result = await saveState(freshDbState(), null);
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.version, 1);
});

test("saveState with no existing row and non-null expectedVersion returns state:null", async () => {
  await query("DELETE FROM app_state WHERE id = 1");
  const result = await saveState(freshDbState(), 5);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.state, null);
    assert.equal(result.version, null);
  }
});

test("sequential saves increment version correctly", async () => {
  await query("DELETE FROM app_state WHERE id = 1");
  const r1 = await saveState(freshDbState(), null);
  assert.equal(r1.ok, true); assert.equal(r1.version, 1);
  const r2 = await saveState(freshDbState(), 1);
  assert.equal(r2.ok, true); assert.equal(r2.version, 2);
  const r3 = await saveState(freshDbState(), 2);
  assert.equal(r3.ok, true); assert.equal(r3.version, 3);
});

test("concurrent saves: one succeeds, other gets 409 conflict", async () => {
  await resetState(1);
  const stateJson = freshDbState();
  const [result1, result2] = await Promise.all([saveState(stateJson, 1), saveState(stateJson, 1)]);
  const results = [result1, result2].filter((r) => r.ok);
  const conflicts = [result1, result2].filter((r) => !r.ok);
  assert.equal(results.length, 1);
  assert.equal(conflicts.length, 1);
  const conflict = conflicts[0] as { ok: false; version: number | null; state: string | null };
  assert.equal(conflict.version, 2);
  assert.ok(conflict.state);
  const loaded = await loadState();
  assert.ok(loaded);
  assert.equal(loaded.version, 2);
});

after(async () => { await harness?.cleanup(); });
