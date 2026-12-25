import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Phase 2.10C — the 409 save-conflict contract, pinned across server and client.
//
// The runtime harness (tests/db-route-auth.runtime.test.ts) executes the route
// with faked storage and proves the response behavior; these pins verify the
// REAL sources agree on the contract:
//   - lib/db.ts returns the authoritative row from inside the save transaction;
//   - both save endpoints answer a genuine conflict with { state, version };
//   - the frontend's conflict-recovery branch consumes exactly those keys;
//   - the 409 shape matches GET /api/db's { state, version } shape.
// Static source pins are used because node:test on this build has no
// test.mock.module() and importing lib/db.ts would open the live database.

const ROUTE = readFileSync(fileURLToPath(new URL("../app/api/db/route.ts", import.meta.url)), "utf8");
const DB_PG = readFileSync(fileURLToPath(new URL("../lib/db-pg.ts", import.meta.url)), "utf8");
const FE = readFileSync(fileURLToPath(new URL("../app/components/InventoryManagement.tsx", import.meta.url)), "utf8");

test("server: both save endpoints return the authoritative { state, version } on a genuine conflict", () => {
  assert.equal(
    (ROUTE.match(/return reply\(\{ state: (?:outcome\.state|conflictState), version: outcome\.version \}, 409\);/g) ?? []).length,
    2,
    "POST and PUT save must both answer 409 with the authoritative state (PUT applies the same RBAC projection as GET)",
  );
  assert.equal(
    (ROUTE.match(/return reply\(\{ error: "Conflict: another writer saved first\. Reload and try again\." \}, 409\);/g) ?? []).length,
    2,
    "the no-authoritative-state conflict keeps the explicit error on both endpoints",
  );
});

test("server: PostgreSQL saveState reads the authoritative row inside the transaction and returns it on conflict", () => {
  assert.match(DB_PG, /SELECT json, version FROM app_state WHERE id = 1 FOR UPDATE/, "the conflict branch needs the stored json, read in the same transaction");
  assert.match(
    DB_PG,
    /if \(expectedVersion !== "latest" && expectedVersion !== serverVersion\) \{\s*return \{ ok: false, state: authoritativeJson, version: serverVersion \};\s*\}/,
    "conflict returns the row just read — never fabricated or stale state",
  );
  assert.match(DB_PG, /return \{ ok: false, state: null, version: null \};/, "the no-row conflict has nothing authoritative to return");
});

test("postgres: saveState locks the singleton row so concurrent writers cannot both win", () => {
  assert.match(DB_PG, /SELECT json, version FROM app_state WHERE id = 1 FOR UPDATE/, "the version check must hold a row lock");
  assert.match(DB_PG, /AND version = \$4/, "the update must be CAS-guarded as a second line of defence");
});

test("contract parity: the 409 body exposes the same keys as GET /api/db", () => {
  assert.match(ROUTE, /reply\(\{ state: stateJson, version: s\.version \}\)/, "GET /api/db contract (possibly redacted)");
  assert.match(ROUTE, /reply\(\{ state: (?:outcome\.state|conflictState), version: outcome\.version \}, 409\)/, "409 contract matches GET exactly");
});

test("frontend: the 409 recovery branch consumes { state, version } via applyServer, and the success path keeps { ok, version }", () => {
  assert.match(
    FE,
    /if \(res\.status === 409 && data\.state\) \{\s*skip\.current = true;\s*(?:failed\.current = true;\s*)?applyServer\(data\.state, data\.version\)/,
    "the frontend auto-recovery path must stay wired to the server's 409 contract",
  );
  assert.match(FE, /if \(res\.ok\) \{\s*versionRef\.current = data\.version;/, "the success path must keep consuming { ok, version }");
});
