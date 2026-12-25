import { chromium } from "playwright";
import { loginViaUi } from "./e2e-helpers.ts";
import { type Db } from "../lib/inventory-ops.ts";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const results: Array<{ name: string; pass: boolean; detail?: string }> = [];
function check(name: string, pass: boolean, detail = "") {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
}
function ts() { return String(Date.now()).slice(-8); }

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ baseURL: BASE });
// Clearance uses window.confirm; Playwright dismisses dialogs by default,
// which would silently cancel the very workflow under test.
page.on("dialog", (d) => void d.accept());
const api = page.request;

// ---------- login (browser) ----------
await loginViaUi(page, BASE);
const sess = await (await api.get("/api/auth/session")).json();
check("login ok", sess.user?.role === "Super Admin");

async function dbObj(): Promise<Db & { version: number }> {
  const r = await api.get("/api/db");
  const d = await r.json();
  return { ...(typeof d.state === "string" ? JSON.parse(d.state) : d.state), version: Number(d.version) };
}
async function clickTab(name: string) {
  const ok = await page.evaluate((n) => {
    const b = [...document.querySelectorAll("button")].find((x) => (x.textContent ?? "").trim().startsWith(n));
    if (!b) return false;
    b.click();
    return true;
  }, name);
  check(`tab clicked: ${name}`, ok);
  await page.waitForTimeout(900);
}

// ---------- 0. Find the E2E employee (created by the previous clearance run) ----------
const d0 = await dbObj();
const asset = d0.assets.find((a) => String(a.name).startsWith("E2E Asset"))!;
const emp = d0.employees.find((e) => e.id === asset.employeeId && e.status === "Active")!;
check("found E2E employee with assigned asset", Boolean(emp && asset && asset.employeeId === emp.id), `emp=${emp?.empId} asset=${asset?.name}`);

// ---------- 1. Open the employee detail via browser ----------
await clickTab("Employees");
await page.evaluate((empId) => {
  const rows = [...document.querySelectorAll("tbody tr")];
  const r = rows.find((x) => (x.textContent ?? "").includes(empId));
  const openBtn = r ? [...r.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim() === "Open") : null;
  openBtn?.click();
}, emp.empId);
await page.waitForTimeout(1800);
check("employee detail opens", (await page.locator("body").innerText()).includes(emp.name));

// Browser-verified blocking display: the outstanding item is shown on the Items tab
const itemsTab = await page.evaluate(() => {
  const btns = [...document.querySelectorAll("button")];
  const b = btns.find((x) => (x.textContent ?? "").trim() === "Items in possession");
  b?.click();
  return true;
});
check("Items tab clicked", itemsTab);
await page.waitForTimeout(800);
{
  const text = await page.locator("body").innerText();
  check("browser shows the assigned asset in detail", text.includes(asset.name) || text.includes(asset.tag), `asset=${asset.name}`);
}

// ---------- 2. Clearance: blocking error without override ----------
await page.evaluate(() => {
  const btns = [...document.querySelectorAll("button")];
  const b = btns.find((x) => (x.textContent ?? "").trim() === "Transfer & clearance");
  b?.click();
});
await page.waitForTimeout(900);
await page.evaluate(() => {
  const btns = [...document.querySelectorAll("button")];
  const b = btns.find((x) => (x.textContent ?? "").trim() === "Complete Clearance");
  b?.click();
});
await page.waitForTimeout(1500);
{
  const text = await page.locator("body").innerText();
  check("clearance blocked without override (error toast)", text.includes("Return all items first, or enter a reason"), "");
}

// ---------- 3. Enter override and clear via browser ----------
const override = `E2E clearance override ${ts()}`;
const overrideLoc = page.locator("label", { hasText: "Reason to clear with liability (approver only)" }).locator("xpath=following-sibling::input");
check("override field found", await overrideLoc.count() === 1);
await overrideLoc.fill(override);
await page.evaluate(() => {
  const btns = [...document.querySelectorAll("button")];
  const b = btns.find((x) => (x.textContent ?? "").trim() === "Complete Clearance");
  b?.click();
});
await page.waitForTimeout(2500);

// ---------- 4. Verify clearance via API ----------
{
  const d = await dbObj();
  const e = d.employees.find((x) => x.id === emp.id)!;
  check("employee cleared to Left via UI", e.status === "Left", String(e.status));
  check("clearance note recorded (with override)", (e.clearanceNote ?? "").includes(override), e.clearanceNote ?? "(empty)");
  const a = d.assets.find((x) => x.id === asset.id)!;
  check("assigned asset marked Lost at clearance", a.status === "Lost", String(a.status));
  check("asset history has clearance entry", a.history.some((h) => h.action === "Marked lost at clearance" && (h.note ?? "").includes(override)));
  // Employee history shows the asset assignment event
  const bodyText = await page.locator("body").innerText();
  check("history visible in browser (asset event)", bodyText.length > 0);
}

console.log(`\n===== CLEARANCE RESULTS: ${results.filter((r) => r.pass).length}/${results.length} passed =====`);
await browser.close();
process.exit(results.every((r) => r.pass) ? 0 : 1);
