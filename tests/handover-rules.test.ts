import test from "node:test";
import assert from "node:assert/strict";
import {
  GROUP_COMPANIES, OFFICE_TYPES, companyDesignations, designationBelongs, officeOptionLabel, parseDesignations, validateOrgChanges,
} from "../lib/org-rules.ts";
import { prepareCompanySetup } from "../lib/setup.ts";
import { validateState } from "../lib/validate-state.ts";
import { buildPrintHtml, exportFileName, sheetCells } from "../lib/export-table.ts";

/* Owner requirements for offices, designations, asset codes and exports (pure, no database). */

test("the 9 group companies have the agreed codes, types and designation counts", () => {
  assert.deepEqual(GROUP_COMPANIES.map((c) => [c.code, c.type, c.designations.length]), [
    ["RCPDL", "Real Estate", 20], ["RCHL", "Real Estate / Holdings", 16], ["RCTI", "Trading", 16],
    ["AFC", "Construction", 19], ["AFAF", "Agriculture", 13], ["RESDA", "Training / Education", 15],
    ["RCGGT", "International Trade", 11], ["ATGTS", "Technical Services", 12], ["RCTM", "Hospitality / Resort", 14],
  ]);
  assert.equal(GROUP_COMPANIES[4].name, "Afseen Agro & Firm", "name kept exactly as given");
  for (const c of GROUP_COMPANIES) assert.equal(new Set(c.designations).size, c.designations.length, `${c.code} has no duplicate designations`);
});

test("office types merge the old company types and the group's types without duplicates", () => {
  const lower = OFFICE_TYPES.map((t) => t.toLowerCase());
  assert.equal(new Set(lower).size, lower.length);
  for (const t of ["Office", "Group Concern", "Property Development", "Holdings", "Real Estate", "Construction", "Corporate Services", "Trading", "Hospitality / Resort"]) {
    assert.ok(OFFICE_TYPES.includes(t), t);
  }
  assert.equal(OFFICE_TYPES.at(-1), "Other");
});

test("first setup creates only the admin and the 9 companies, and the state is valid", () => {
  const r = prepareCompanySetup({ companyName: "Real Capita Group", fullName: "Owner", username: "owner1", email: "o@example.com", password: "password-1" });
  assert.equal(r.ok, true);
  if (!r.ok) return;
  const state = JSON.parse(r.value.str);
  assert.equal(state.users.length, 1);
  assert.equal(state.companies.length, 9);
  assert.equal(new Set(state.companies.map((c: { id: string }) => c.id)).size, 9);
  assert.deepEqual([state.employees, state.departments, state.assets, state.products, state.vendors], [[], [], [], [], []]);
  assert.equal(state.companies[0].designations.length, 20);
  assert.equal(validateState(state).ok, true);
});

const office = (id: string, name: string, extra: Record<string, unknown> = {}) => ({ id, name, code: id.toUpperCase(), type: "Trading", location: "", status: "Active", ...extra });

test("offices of the same company share one designation list and show their location in dropdowns", () => {
  const companies = [
    office("a", "RC Holdings Limited", { location: "Gulshan", designations: ["Director", "Land Officer"] }),
    office("b", "rc holdings limited", { location: "Banani", designations: ["Accounts Executive", "director"] }),
    office("c", "RC TentMartin", { designations: ["Chef"] }),
  ];
  assert.deepEqual(companyDesignations(companies, "b"), ["Accounts Executive", "director", "Land Officer"]);
  assert.ok(designationBelongs(companies, "a", "accounts executive"));
  assert.ok(!designationBelongs(companies, "c", "Director"));
  assert.equal(officeOptionLabel(companies, companies[0]), "RC Holdings Limited — Gulshan");
  assert.equal(officeOptionLabel(companies, companies[2]), "RC TentMartin");
  assert.deepEqual(parseDesignations(" Manager \n manager, Chef ,,"), ["Manager", "Chef"]);
});

test("server rejects a new or changed employee whose designation is not at the company", () => {
  const companies = [office("a", "A", { designations: ["Chef"] }), office("b", "B", { designations: ["Driver"] })];
  const prev = { companies, employees: [{ id: "e1", companyId: "a", designation: "Old Title" }], assets: [] };
  // An old employee with an old designation still saves while untouched.
  assert.equal(validateOrgChanges(prev, prev).ok, true);
  const added = { ...prev, employees: [...prev.employees, { id: "e2", companyId: "a", designation: "Driver" }] };
  assert.match((validateOrgChanges(prev, added) as { error: string }).error, /not in the selected company's list/);
  const moved = { ...prev, employees: [{ id: "e1", companyId: "b", designation: "Old Title" }] };
  assert.equal(validateOrgChanges(prev, moved).ok, false, "a company change re-checks the designation");
  const fixed = { ...prev, employees: [{ id: "e1", companyId: "b", designation: "Driver" }] };
  assert.equal(validateOrgChanges(prev, fixed).ok, true);
  const blank = { ...prev, employees: [...prev.employees, { id: "e3", companyId: "a", designation: "" }] };
  assert.equal(validateOrgChanges(prev, blank).ok, true, "designation stays optional");
});

test("server requires an asset code on new assets and unique codes on new offices", () => {
  const prev = { companies: [office("a", "A")], employees: [], assets: [{ id: "x1", serial: "" }] };
  assert.equal(validateOrgChanges(prev, prev).ok, true, "a legacy asset without a code still saves while untouched");
  const noCode = { ...prev, assets: [...prev.assets, { id: "x2", serial: "  " }] };
  assert.match((validateOrgChanges(prev, noCode) as { error: string }).error, /asset code/);
  const cleared = { companies: prev.companies, employees: [], assets: [{ id: "x3", serial: "" }] };
  assert.equal(validateOrgChanges({ ...prev, assets: [{ id: "x3", serial: "LAP-1" }] }, cleared).ok, false, "a code cannot be removed");
  const dupOffice = { ...prev, companies: [...prev.companies, { ...office("b", "B"), code: "a" }] };
  assert.match((validateOrgChanges(prev, dupOffice) as { error: string }).error, /already used/);
  const renamed = { ...prev, companies: [{ ...office("a", "A renamed") }] };
  assert.equal(validateOrgChanges(prev, renamed).ok, true, "renaming an office keeps its code valid");
});

test("Excel cells keep numbers numeric and neutralize formula text", () => {
  const [head, row] = sheetCells([["Name", "Qty"], ["=HYPERLINK(\"x\")", -3], ["@cmd", "+1"]].slice(0, 2));
  assert.equal(head[0].fontWeight, "bold");
  assert.deepEqual([row[0].value, row[0].type], ["'=HYPERLINK(\"x\")", String]);
  assert.deepEqual([row[1].value, row[1].type], [-3, Number]);
  assert.equal(sheetCells([["h"], ["@cmd"]])[1][0].value, "'@cmd");
  assert.equal(sheetCells([["h"], ["রিয়েল ক্যাপিটা"]])[1][0].value, "রিয়েল ক্যাপিটা", "Bangla text unchanged");
});

test("PDF page has title, date, repeated headings, page numbers, landscape for wide tables and escaped text", () => {
  const html = buildPrintHtml("Asset register", [["A", "B"], ["<b>x</b>", 5], ["কম্পিউটার", 1]], "assets-2026-12-25", new Date(2026, 11, 25, 10, 30));
  assert.match(html, /<title>assets-2026-12-25<\/title>/);
  assert.match(html, /<h1>Asset register<\/h1>/);
  assert.match(html, /25 Dec 2026/);
  assert.match(html, /thead\{display:table-header-group\}/);
  assert.match(html, /counter\(page\)/);
  assert.match(html, /size:A4 portrait/);
  assert.match(html, /&lt;b&gt;x&lt;\/b&gt;/);
  assert.match(html, /কম্পিউটার/);
  assert.match(html, /Save as PDF/);
  assert.match(buildPrintHtml("Wide", [["1", "2", "3", "4", "5", "6", "7"]], "w"), /size:A4 landscape/);
  assert.equal(exportFileName("Stock movement 2026-01-01", new Date(2026, 0, 5)), "stock-movement-2026-01-01-2026-01-05");
});

test("Excel export does not start a Web Worker (the CSP blocks blob: workers)", async () => {
  const { readFileSync } = await import("node:fs");
  const menu = readFileSync(new URL("../app/components/ExportMenu.tsx", import.meta.url), "utf8");
  const proxy = readFileSync(new URL("../proxy.ts", import.meta.url), "utf8");
  assert.match(menu, /write-excel-file\/universal-single-thread/);
  assert.doesNotMatch(menu, /write-excel-file\/browser/, "the browser build zips in a blob: Web Worker");
  assert.doesNotMatch(proxy, /worker-src[^"]*blob:/, "if blob: workers are ever allowed, revisit this test");
});

test("Excel sheet names never contain characters Excel rejects", async () => {
  const { sheetName } = await import("../lib/export-table.ts");
  assert.equal(sheetName("Asset report: Register"), "Asset report Register");
  assert.equal(sheetName("a/b\\c?d*e[f]g"), "a b c d e f g");
  assert.equal(sheetName("x".repeat(40)).length, 31);
  assert.equal(sheetName(" : "), "Sheet1");
});

test("every HTML pattern attribute is a valid regular expression for modern browsers (v flag)", async () => {
  const { readFileSync, readdirSync } = await import("node:fs");
  const files = ["../app/page.tsx", ...readdirSync(new URL("../app/components/", import.meta.url)).map((f) => `../app/components/${f}`)];
  for (const f of files) {
    const src = readFileSync(new URL(f, import.meta.url), "utf8");
    for (const m of src.matchAll(/pattern="([^"]+)"/g)) {
      assert.doesNotThrow(() => new RegExp(`^(?:${m[1]})$`, "v"), `${f}: pattern ${m[1]}`);
    }
  }
});
