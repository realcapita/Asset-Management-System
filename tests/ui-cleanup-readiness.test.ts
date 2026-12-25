import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/**
 * Regression contracts for the client-requested UI cleanup. These static
 * checks complement the browser E2E script, which verifies the same areas by
 * rendering the real app against a disposable PostgreSQL target.
 */

const read = (path: string) => readFileSync(path, "utf8").replace(/\r\n/g, "\n");
const PAGE = read("app/page.tsx");
const COMPANY = read("app/components/CompanyManagement.tsx");
const INVENTORY = read("app/components/InventoryManagement.tsx");
const OPS = read("lib/inventory-ops.ts");

function section(source: string, start: string, end?: string): string {
  const from = source.indexOf(start);
  assert.ok(from >= 0, `missing section start ${start}`);
  if (!end) return source.slice(from);
  const to = source.indexOf(end, from + start.length);
  assert.ok(to > from, `missing section end ${end}`);
  return source.slice(from, to);
}

test("dashboard no longer renders the three removed summary cards or purchase chart", () => {
  const dashboard = section(PAGE, "function Dashboard(", "function Approvals(");

  for (const removed of ['Stat title="Pending Approvals"', "Received This Month (cost)", "Outstanding Employee Stock", "Purchase vs Issue"]) {
    assert.doesNotMatch(dashboard, new RegExp(removed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), `${removed} card/chart must be removed`);
  }
  assert.match(dashboard, /title="Product Types"/);
  assert.match(dashboard, /title="Low Stock"/);
  assert.match(dashboard, /title="Active Employees"/);
});

test("stock alerts render both a header signal and a persistent popup", () => {
  const rail = section(PAGE, "function StockAlertRail(");
  assert.match(rail, /aria-label="Active stock alerts"/, "the persistent signal must be discoverable");
  assert.match(rail, /aria-label="Dismiss alert"/, "the X control must be a local dismissal control");
  assert.match(rail, /useState<Set<string>>/, "dismissed signals must be tracked in local UI state");
  assert.match(rail, /alerts\.filter\(\(a\) => !dismissed\.has\(a\.product\.id\)\)/, "dismissed alerts must be filtered out");
  assert.doesNotMatch(rail, /fixed top-|z-\[60\]|className="[^"]*fixed/, "the header signal must not cover page content");
  assert.match(rail, /onOpen/, "the signal must hand full alert details to the notification center");
  assert.match(PAGE, /<StockAlertRail alerts=\{stockAlerts\} onOpen=\{\(\) => setBell\(true\)\}/);
  assert.doesNotMatch(rail, /ctx\.monitor/, "local signal dismissal must never change alert data");

  const popup = section(PAGE, "function StockAlertPopup(", "function StockAlertRail(");
  assert.match(popup, /aria-label="Active stock alert popup"/, "the persistent popup must be discoverable");
  assert.match(popup, /<article[\s\S]{0,160}role="status"/, "each alert must be exposed as a live status card");
  // Alerts come from each product's Minimum (red) and Mid (amber) stock levels.
  assert.match(popup, /data-level=\{critical \? "critical" : "warning"\}/, "the popup must expose its severity");
  assert.match(popup, /At minimum · alert at/);
  assert.match(popup, /Mid level · alert at/);
  assert.match(popup, /a\.product\.name/, "the popup must show the product name");
  assert.match(popup, /a\.product\.code/, "the popup must show the product code");
  assert.match(popup, /onOpenProduct\(a\.product\.id\)/, "a row must open the product");
  assert.match(popup, /aria-label="Dismiss alert" title="Hide this popup only"/, "the popup dismissal must be explicitly local");
  assert.match(popup, /useState<Set<string>>/, "dismissed popups must be tracked in local UI state");
  assert.match(popup, /\$\{a\.product\.id\}:\$\{a\.level\}/, "popup dismissal must be keyed by product and level");
  assert.doesNotMatch(popup, /ctx\.monitor/, "popup dismissal must never change stock data");
  assert.match(PAGE, /<StockAlertPopup alerts=\{stockAlerts\} onOpenProduct=\{openProduct\} \/>/);
  assert.match(PAGE, /const stockAlerts = computeStockAlerts\(db, ctx\.stock\)/, "alerts are derived from minimum/mid levels");

  const notifications = section(PAGE, "function NotificationsPanel(", "function Palette(");
  assert.match(notifications, /onOpenProduct\(a\.product\.id\)/, "alerts must remain actionable");
});

test("company area is named Organization and offices use one Office Type list (no Company Type)", () => {
  assert.match(PAGE, /name: "Companies", label: "Organization"/, "sidebar must use the Organization label");
  assert.match(PAGE, /const currentLabel[\s\S]{0,200}allItems\.find/, "breadcrumb must use the visible page label");
  assert.match(COMPANY, /title="Organization"/, "page section must be renamed");
  assert.doesNotMatch(COMPANY, /title="Companies, Offices & Departments"/);
  // Owner change: the Company Type field is gone; its options live in the Office Type list.
  assert.match(COMPANY, /OFFICE_TYPES/, "Office Type options come from the merged list");
  assert.doesNotMatch(COMPANY, /label="Company Type"/);
  assert.match(COMPANY, /officeCategory: "Office"/, "new offices keep the legacy category value");
  assert.doesNotMatch(COMPANY, /title="Corporate Offices"|title="Sales Offices"/);
  assert.match(OPS, /OfficeCategory =[^\n]*"Office"/, "Office must be a supported saved value");
  assert.match(OPS, /Corporate Office/, "legacy saved values must remain valid");
});

test("employee summary keeps Active Employees and drops the other three cards", () => {
  const employees = section(COMPANY, 'title="Employees"', "{show && (");
  for (const removed of ["Holding Reusable Items", "Awaiting Acknowledgement", "Left / Cleared"]) {
    assert.doesNotMatch(employees, new RegExp(removed), `${removed} card must be removed`);
  }
  assert.match(employees, /title="Active Employees"/);
});

test("asset UI removes warranty alerts, fields, columns and badges but keeps warranty data compatible", () => {
  const assets = section(COMPANY, "function Assets(");
  assert.doesNotMatch(assets, /Warranty Alerts|Warranty Until|"Warranty"|"Warranty until"|warnOf\(/i, "no warranty UI copy may be rendered");
  assert.match(assets, /warrantyUntil:/, "existing warranty values must still be preserved on save");
});

test("vendor table drops returned value, credit received and net payable while retaining credit workflow", () => {
  const vendors = section(INVENTORY, "function VendorsTab(", "/* ---------- ledger & adjustments ---------- */");
  for (const removed of ["Returned value", "Credit received", "Net payable"]) {
    assert.doesNotMatch(vendors, new RegExp(removed, "i"), `${removed} column must be removed`);
  }
  assert.match(INVENTORY, /Mark credited/, "vendor credit recording workflow must remain");
  assert.match(vendors, /colSpan=\{6\}/, "expanded vendor row must span the reduced column count");
});

test("stock adjustment UI is named Stock History and no longer asks for a reason", () => {
  const ledger = section(INVENTORY, "function LedgerTab(", "/* ---------- stock take");
  assert.match(INVENTORY, /label: "Stock History"/);
  assert.match(ledger, /title="Stock History"/);
  assert.match(ledger, /Stock history product filter/);
  assert.doesNotMatch(ledger, /Field label="Reason \*"/);
  assert.doesNotMatch(ledger, /heads=\{\["Reference", "Product", "Type", "Qty", "Reason"/);
  assert.match(ledger, /reason: `\$\{f\.kind\} adjustment`/, "the backend-required reason must be generated without a UI field");
});

test("settings removes approval rules and backup reminder input without deleting settings data", () => {
  const backup = section(PAGE, "function BackupPage(", "function StockAlertRail(");
  assert.doesNotMatch(backup, /Approval Rules/);
  assert.doesNotMatch(backup, /Backup reminder every/);
  assert.doesNotMatch(backup, /toggleRule\(/);
  assert.match(backup, /Dead stock after/);
  assert.match(OPS, /approvals:/, "approval settings must remain in the shared state contract");
  assert.match(OPS, /backupReminderDays/, "backup reminder setting must remain in the shared state contract");
});
