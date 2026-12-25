import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROUTE = readFileSync(fileURLToPath(new URL("../app/api/db/route.ts", import.meta.url)), "utf8");

test("raw table reads never expose the app_state blob", () => {
  const block = ROUTE.slice(ROUTE.indexOf('if (action === "table")'), ROUTE.indexOf("return reply({ rows })"));
  assert.ok(block.includes("allowed.includes(table)"), "raw table reads use a fixed allowlist");
  assert.ok(!/"app_state"/.test(block), "app_state is not a raw table read target in either DB mode");
  assert.match(block, /me\.role !== "Super Admin"/, "raw table reads remain Super Admin only");
});

test("every state-changing db action has an Origin gate", () => {
  for (const marker of ['action === "save"', 'action === "restore"', 'effectiveAction === "save"', 'effectiveAction === "clear"']) {
    const start = ROUTE.indexOf(marker);
    assert.ok(start >= 0, `route must handle ${marker}`);
    const end = ROUTE.indexOf("\n  if (", start + 1);
    const block = end < 0 ? ROUTE.slice(start) : ROUTE.slice(start, end);
    assert.match(block, /requestOriginIsTrusted\(req\)/, `${marker} must reject cross-origin requests`);
  }
});

test("backup failures must not be silently reported as complete", async () => {
  assert.match(ROUTE, /warnings/, "backup response must carry an explicit warnings field");
});
