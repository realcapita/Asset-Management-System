import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { normalizeDb, seedDb } from "../lib/inventory-ops.ts";
import { validateState } from "../lib/validate-state.ts";

/* Backup/restore envelope integrity + restore contract. */

test("backup-shaped state passes server-side validateState (envelope integrity)", () => {
  const backup = normalizeDb(seedDb());
  assert.ok(backup, "seedDb must normalize");
  const v = validateState(backup);
  assert.equal(v.ok, true, "backup must pass server-side validation");
});

test("validateState rejects corrupt or foreign payloads", () => {
  const cases: unknown[] = [
    null,
    "nope",
    [],
    {},
    (() => { const d = normalizeDb(seedDb())!; d.users = []; return d; })(),
    (() => { const d = normalizeDb(seedDb())!; d.users = d.users.map((u, i) => (i === 0 ? { ...u, role: "Root" as never } : u)); return d; })(),
    (() => { const d = normalizeDb(seedDb())!; d.users = d.users.map((u) => ({ ...u, active: "yes" as unknown as boolean })); return d; })(),
    (() => { const d = normalizeDb(seedDb())!; d.ledger = [{ productId: "p-1" } as never]; return d; })(),
    (() => { const d = normalizeDb(seedDb())!; d.ledger = [{ productId: "p-1", qty: "lots" as unknown as number } as never]; return d; })(),
    (() => { const d = normalizeDb(seedDb())!; d.ledger = [{ ...d.ledger[0], date: "" } as never]; return d; })(),
    (() => { const d = normalizeDb(seedDb())!; d.counters = { GRN: -1 }; return d; })(),
  ];
  for (const c of cases) assert.equal(validateState(c).ok, false, `must reject: ${JSON.stringify(c)?.slice(0, 60)}`);
});

test("corrupt backup JSON is rejected by normalizeDb", () => {
  assert.equal(normalizeDb("not json{"), null);
  assert.equal(normalizeDb("[1,2]"), null);
});

test("restore path enforces Super Admin + envelope validation (contract)", () => {
  const src = readFileSync(fileURLToPath(new URL("../app/api/db/route.ts", import.meta.url)), "utf8");
  assert.match(src, /action === "restore"[\s\S]{0,600}role !== "Super Admin"/);
  assert.match(src, /validateState\(parsed\)/);
});
