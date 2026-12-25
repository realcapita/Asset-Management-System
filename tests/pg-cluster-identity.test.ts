import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { assertPgTestClusterIdentity } from "./pg-test-target.ts";
import { setupPgHarness } from "./pg-harness.ts";

const NAME = "rcims_ho_setup_test";
const ENV_KEY = "PG_TEST_CLUSTER_SYSTEM_ID";

let original: string | undefined;
let harness: Awaited<ReturnType<typeof setupPgHarness>>;

before(async () => {
  original = process.env[ENV_KEY];
  delete process.env[ENV_KEY];
  harness = await setupPgHarness(NAME);
});

after(async () => {
  if (original === undefined) delete process.env[ENV_KEY];
  else process.env[ENV_KEY] = original;
  await harness?.cleanup();
});

test("harness pins and verifies the physical PostgreSQL cluster identity", async () => {
  const pinned = process.env[ENV_KEY];
  assert.ok(pinned && /^\d+$/.test(pinned), `missing or invalid pinned cluster id: ${pinned}`);
  assert.equal(await assertPgTestClusterIdentity(NAME), pinned);
});

test("a different cluster identity is refused before any scratch reset", async () => {
  const pinned = process.env[ENV_KEY];
  process.env[ENV_KEY] = pinned === "1" ? "2" : "1";
  try {
    await assert.rejects(
      () => assertPgTestClusterIdentity(NAME),
      /identity mismatch|Refusing/i,
    );
  } finally {
    process.env[ENV_KEY] = pinned;
  }
  assert.equal(process.env[ENV_KEY], pinned, "a rejected identity must not clear the pinned value");
});
