import test from "node:test";
import assert from "node:assert/strict";
import { stateHasActiveUsers } from "../lib/setup.ts";
import { seedDb } from "../lib/inventory-ops.ts";

/* Unit tests for setup-status detection: stateHasActiveUsers is the
 * authoritative check that "the application user registry (app_state) has
 * no active users" — including the migrated target whose users-table rows
 * are migration-synthesized FK placeholders. */

test("stateHasActiveUsers: empty/malformed/baseline states report false", () => {
  assert.equal(stateHasActiveUsers(null), false);
  assert.equal(stateHasActiveUsers(undefined), false);
  assert.equal(stateHasActiveUsers(""), false);
  assert.equal(stateHasActiveUsers("{not valid json"), false);
  assert.equal(stateHasActiveUsers({}), false);
  assert.equal(stateHasActiveUsers({ users: [] }), false);
  assert.equal(stateHasActiveUsers({ users: [{ id: "u", name: "n", role: "Super Admin", active: false }] }), false);
  assert.equal(stateHasActiveUsers('{"integration":"baseline"}'), false);
});

test("stateHasActiveUsers: states with active users report true", () => {
  assert.equal(stateHasActiveUsers(JSON.stringify(seedDb())), true, "seedDb has active users (u-1 Super Admin)");
  assert.equal(
    stateHasActiveUsers({ users: [{ id: "u-1", name: "Admin", role: "Super Admin", active: true }] }),
    true,
  );
  assert.equal(
    stateHasActiveUsers({ users: [{ id: "u-1", name: "x", role: "Manager", active: true }] }),
    true,
  );
});
