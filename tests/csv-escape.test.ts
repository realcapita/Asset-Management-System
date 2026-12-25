import test from "node:test";
import assert from "node:assert/strict";
import { escapeCsvCell } from "../lib/csv-escape.ts";

/* CSV formula-injection protection and RFC 4180 quoting for exported data. */

test("escapeCsvCell quotes and doubles embedded quotes", () => {
  assert.equal(escapeCsvCell("hello world"), '"hello world"');
  assert.equal(escapeCsvCell(42), '"42"');
  assert.equal(escapeCsvCell(null), '""');
  assert.equal(escapeCsvCell(undefined), '""');
  assert.equal(escapeCsvCell("say \"hi\""), '"say ""hi"""');
});

test("escapeCsvCell neutralizes Excel formula injection", () => {
  const triggers = ["=cmd", "+sum(a1)", "-10", "@sumproduct(a)", "\t=rand()", "=HYPERLINK(\"http://x\")"];
  for (const v of triggers) {
    const expected = '"' + "'" + v.replace(/"/g, '""') + '"';
    assert.equal(escapeCsvCell(v), expected, `should neutralize: ${v}`);
  }
});

test("escapeCsvCell keeps numeric cells numeric for spreadsheet sums", () => {
  assert.equal(escapeCsvCell(-1250), '"-1250"');
  assert.equal(escapeCsvCell(0.5), '"0.5"');
  assert.equal(escapeCsvCell("-1250"), '"\'-1250"', "text-looking formulas are still neutralized");
});

test("escapeCsvCell leaves ordinary values unchanged", () => {
  assert.equal(escapeCsvCell("A4 Paper"), '"A4 Paper"');
  assert.equal(escapeCsvCell("Total: 500 BDT"), '"Total: 500 BDT"');
});
