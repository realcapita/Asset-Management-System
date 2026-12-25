import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Regression guard for the Receiving freeze: the challan HEAD probe must not
// depend on a freshly computed array, and a no-change result must not create a
// new Set that forces another render.
const INVENTORY = readFileSync(
  fileURLToPath(new URL("../app/components/InventoryManagement.tsx", import.meta.url)),
  "utf8"
);

const receivingStart = INVENTORY.indexOf("function ReceivingTab");
const receivingEnd = INVENTORY.indexOf("/* ---------- distribution ---------- */");
const RECEIVING = INVENTORY.slice(receivingStart, receivingEnd);

test("receiving challan probe has a stable dependency and preserves unchanged state", () => {
  assert.match(RECEIVING, /const rows\s*=\s*useMemo\(/, "rows must be memoized so the effect does not rerun after its own setState");
  assert.match(RECEIVING, /\[db\.receipts, db\.vendors, q\]/, "rows must only change when receipts, vendors or the search query change");
  assert.match(RECEIVING, /setMissing\(\(prev\) =>/, "an unchanged missing-file set must be preserved instead of replaced");
  assert.match(RECEIVING, /\[rows\]/, "the HEAD probe effect must keep its single stable rows dependency");
});
