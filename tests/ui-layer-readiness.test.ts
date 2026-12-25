import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Static contracts for the browser-visible layering and dialog semantics that
// were confirmed defective during the handover audit. Runtime viewport checks
// are recorded separately in the handover report.
const PAGE = readFileSync("app/page.tsx", "utf8");
const GLOBAL = readFileSync("app/globals.css", "utf8").replace(/\r\n/g, "\n");
const INVENTORY = readFileSync("app/components/InventoryManagement.tsx", "utf8");
const COMPANY = readFileSync("app/components/CompanyManagement.tsx", "utf8");

test("stock alerts layer a persistent popup below navigation and dialogs", () => {
  const rail = PAGE.slice(PAGE.indexOf("function StockAlertRail("));
  assert.match(rail, /aria-label="Active stock alerts"/);
  assert.doesNotMatch(rail, /pointer-events-none fixed|fixed top-|fixed bottom-|absolute inset-0/, "the header signal must stay in document flow");
  assert.doesNotMatch(rail, /z-\[\d+\]/, "the header signal must not claim an overlay layer");
  assert.match(PAGE, /rc-header sticky top-0 z-\[75\]/);
  assert.match(PAGE, /rc-sidebar fixed inset-y-0 left-0 z-\[75\]/);
  assert.match(PAGE, /rc-overlay fixed inset-0 z-\[75\]/);
  assert.match(PAGE, /<StockAlertRail alerts=\{stockAlerts\} onOpen=\{\(\) => setBell\(true\)\}/);

  const popupCode = PAGE.slice(PAGE.indexOf("function StockAlertPopup("), PAGE.indexOf("function StockAlertRail("));
  assert.match(popupCode, /className="rc-stock-popup-container" aria-label="Active stock alert popup"/);
  assert.match(PAGE, /<StockAlertPopup alerts=\{stockAlerts\} onOpenProduct=\{openProduct\} \/>/);
  const popupCss = GLOBAL.slice(GLOBAL.indexOf(".rc-stock-popup-container {"), GLOBAL.indexOf(".rc-stock-popup {"));
  assert.match(popupCss, /position:\s*fixed/);
  assert.match(popupCss, /z-index:\s*70;/);
  const popupZ = Number(popupCss.match(/z-index:\s*(\d+)/)?.[1]);
  assert.ok(Number.isFinite(popupZ) && popupZ < 75, `popup z-index ${popupZ} must stay below the z-75 navigation layers`);
  assert.match(INVENTORY, /data-modal-layer="lightbox"[\s\S]{0,120}z-\[90\]/);
  assert.match(INVENTORY, /data-modal-layer="details"[\s\S]{0,120}z-\[80\]/);
  assert.match(COMPANY, /z-\[85\]|z-\[88\]/);
  assert.ok(popupZ < 80, `popup z-index ${popupZ} must stay below the lowest modal layer (z-80)`);
  assert.match(GLOBAL, /body:has\(\[role="dialog"\]\) \.rc-stock-popup-container \{[\s\S]*?opacity:\s*0[\s\S]*?pointer-events:\s*none/);
});

test("inline popovers and cards do not claim modal semantics", () => {
  const notifications = PAGE.slice(PAGE.indexOf("function NotificationsPanel"), PAGE.indexOf("function Palette"));
  assert.doesNotMatch(notifications, /aria-modal/);
  const card = INVENTORY.slice(INVENTORY.indexOf("export function Card"), INVENTORY.indexOf("export function CountUp"));
  assert.doesNotMatch(card, /aria-modal/);
  const dialogCard = COMPANY.slice(COMPANY.indexOf("function DialogCard"), COMPANY.indexOf("function LabeledSearchBox"));
  assert.doesNotMatch(dialogCard, /aria-modal/);
});

test("true modal layers trap focus, handle Escape and identify their layer", () => {
  assert.match(INVENTORY, /data-modal-layer="lightbox"/);
  assert.match(INVENTORY, /data-modal-layer="details"/);
  assert.match(INVENTORY, /previous\?\.focus\?\.\(\)/);
  assert.match(INVENTORY, /e\.key === "Escape"/);
  assert.match(INVENTORY, /document\.querySelector\('\[data-modal-layer="lightbox"\]'\)/);
});

test("report export is hidden without report.view permission", () => {
  const exportAt = INVENTORY.indexOf("<ExportMenu title={`Stock movement");
  assert.ok(exportAt >= 0);
  const before = INVENTORY.slice(Math.max(0, exportAt - 220), exportAt);
  assert.match(before, /can\("report\.view"\)/);
});

test("restore re-reads authoritative state and version rather than pushing the parsed backup", () => {
  assert.match(PAGE, /ctx\.reload\(\)/);
  assert.doesNotMatch(PAGE, /run\(\(\) => \(\{\s*db: restored/);
});

test("stock alert labels come from each product's minimum and mid levels", () => {
  // The baseline/threshold-percentage monitoring was replaced by two levels per product.
  assert.doesNotMatch(PAGE, /thresholdPercent|baselineQty|confirmed baseline|initial-stock confirmation/i, "no baseline or threshold percentage remains in the shell");
  assert.match(PAGE, /At minimum/);
  assert.match(PAGE, /Mid level/);
  assert.match(PAGE, /a\.product\.minStock/);
  assert.match(PAGE, /a\.product\.midStock/);
});
