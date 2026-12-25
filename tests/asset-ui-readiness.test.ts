import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const COMPANY = readFileSync(path.join(ROOT, "app/components/CompanyManagement.tsx"), "utf8");
const VISUALS = readFileSync(path.join(ROOT, "app/components/AssetVisuals.tsx"), "utf8");
const CSS = readFileSync(path.join(ROOT, "app/globals.css"), "utf8");
const OPS = readFileSync(path.join(ROOT, "lib/inventory-ops.ts"), "utf8");
const VALIDATE = readFileSync(path.join(ROOT, "lib/validate-state.ts"), "utf8");
const DB_ROUTE = readFileSync(path.join(ROOT, "app/api/db/route.ts"), "utf8");
const E2E_RUNNER = readFileSync(path.join(ROOT, "scripts/run-browser-e2e.mjs"), "utf8");

function section(src: string, start: string, end?: string): string {
  const from = src.indexOf(start);
  assert.notEqual(from, -1, `missing section: ${start}`);
  const to = end ? src.indexOf(end, from) : -1;
  return to === -1 ? src.slice(from) : src.slice(from, to);
}

test("asset workspace has a dedicated profile, lifecycle actions and report views", () => {
  const assets = section(COMPANY, "function Assets(");
  for (const token of [
    "AssetDrawer", "AssetTimeline", "AssetStatusPill", "AssetConditionPill",
    "openAction(\"assign\"", "openAction(\"transfer\"", "openAction(\"return\"",
    "openAction(\"verify\"", "openAction(\"condition\"", "discrepancy",
    "assetReport(", "Register Asset",
  ]) {
    assert.ok(assets.includes(token), `asset UI must include ${token}`);
  }
  assert.match(COMPANY, /ASSET_REPORTS/, "all five report definitions must remain available");
  assert.match(COMPANY, /function AssetDrawer\(/, "asset profile drawer must exist");
  assert.match(COMPANY, /function AssetTimeline\(/, "full lifecycle timeline must exist");
  assert.match(COMPANY, /aria-modal="true"/, "asset profile must be an accessible modal surface");
  assert.match(COMPANY, /assetHolderLabel/, "custody must use the shared holder resolver");
});

test("asset visuals are local, category-aware SVG artwork with a scoped design language", () => {
  assert.match(COMPANY, /AssetHeroArtwork/, "hero must use the local editorial centrepiece");
  assert.match(COMPANY, /AssetCategoryArt/, "records without photos must use local artwork");
  assert.match(VISUALS, /function assetVisualKind/, "category mapping must be explicit");
  for (const kind of ["laptop", "monitor", "printer", "chair", "network", "general"]) {
    assert.ok(VISUALS.includes(`"${kind}"`), `missing local art family: ${kind}`);
  }
  assert.doesNotMatch(VISUALS, /https?:\/\//, "artwork must not fetch remote assets");
  assert.match(CSS, /\.rc-asset-hero-editorial/, "hero styling must be scoped to assets");
  assert.match(CSS, /\.rc-asset-overview/, "portfolio overview must not reuse the generic stat row");
  assert.match(CSS, /\.rc-asset-report-studio/, "reports need their own design language");
  assert.match(CSS, /@media \(prefers-reduced-motion: reduce\)/, "motion must respect reduced-motion");
});

test("asset UI keeps simplified presentation while preserving saved compatibility fields", () => {
  const assets = section(COMPANY, "function Assets(");
  assert.doesNotMatch(assets, /Warranty Alerts|Warranty Until|"Warranty"|"Warranty until"|warnOf\(/i);
  assert.match(assets, /warrantyUntil:/, "existing values must still be preserved on save");
});

test("asset lifecycle is permission-gated and validated server-side", () => {
  const assets = section(COMPANY, "function Assets(");
  assert.match(assets, /can\("asset\.manage"\)/, "asset actions must be gated by asset.manage");
  assert.match(assets, /Your role can view asset records but cannot change them/, "view-only users need a clear state");
  assert.match(OPS, /RC-FA-\$\{String\(n\)\.padStart\(4, "0"\)\}/, "stable tag format must be generated in the domain");
  assert.match(VALIDATE, /Duplicate asset tag/, "server must reject duplicate asset identities");
  assert.match(VALIDATE, /Invalid asset status/, "server must reject impossible lifecycle states");
  assert.match(DB_ROUTE, /RC-FA/, "counter reconciliation must understand the fixed-asset tag format");
  assert.match(E2E_RUNNER, /scripts\/app-e2e-assets\.ts/, "asset browser suite must run in the E2E launcher");
});
