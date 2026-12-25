if (process.env.E2E_SCRIPT_APPROVED !== "1") throw new Error("Refusing to run E2E/debug script without E2E_SCRIPT_APPROVED=1");
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "playwright";
import { loginViaUi, requireE2ePassword } from "./e2e-helpers.ts";

void requireE2ePassword();
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const VIEWPORTS = [
  { width: 1920, height: 1080 },
  { width: 1366, height: 768 },
  { width: 768, height: 1024 },
  { width: 360, height: 800 },
] as const;
const results: Array<{ name: string; pass: boolean; detail?: string }> = [];
function check(name: string, pass: boolean, detail = ""): void {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
}

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ baseURL: BASE, viewport: { width: 1366, height: 768 } });
const api = page.request;
const consoleErrors: string[] = [];
const pageErrors: string[] = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
page.on("pageerror", (e) => pageErrors.push(e.message));

type State = Record<string, unknown> & { version: number };
async function dbObj(): Promise<State> {
  const r = await api.get("/api/db");
  if (!r.ok) throw new Error(`db get failed ${r.status()}`);
  const payload = await r.json();
  const state = typeof payload.state === "string" ? JSON.parse(payload.state) : payload.state;
  return { ...state, version: Number(payload.version) };
}
async function waitForState(label: string, predicate: (s: State) => boolean): Promise<State> {
  for (let i = 0; i < 30; i += 1) {
    const state = await dbObj();
    if (predicate(state)) return state;
    await sleep(250);
  }
  throw new Error(`timed out waiting for state: ${label}`);
}
async function clickNav(label: string): Promise<boolean> {
  const ok = await page.evaluate((text) => {
    const button = [...document.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim() === text);
    if (!button) return false;
    button.click();
    return true;
  }, label);
  if (ok) await page.waitForTimeout(500);
  return ok;
}
async function checkPopupBelowHeader(label: string): Promise<void> {
  const layers = await page.evaluate(() => {
    const zIndex = (el: Element) => Number.parseInt(getComputedStyle(el).zIndex, 10);
    const header = document.querySelector(".rc-header");
    const live = document.querySelector('[aria-label="Active stock alert popup"]');
    if (live) return { popup: zIndex(live), header: header ? zIndex(header) : Number.NaN, source: "live popup" };
    // No popup in this fixture: check the authored layer via an inert probe.
    const probe = document.createElement("div");
    probe.className = "rc-stock-popup-container";
    probe.style.display = "none";
    document.body.appendChild(probe);
    const popup = zIndex(probe);
    probe.remove();
    return { popup, header: header ? zIndex(header) : Number.NaN, source: "popup css" };
  });
  check(`${label}: stock popup layer is below header z-index`, Number.isFinite(layers.popup) && Number.isFinite(layers.header) && layers.popup < layers.header, `${layers.source}: popup=${layers.popup}, header=${layers.header}`);
}
async function dismissPopupIfPresent(label: string): Promise<void> {
  const popup = page.locator('[aria-label="Active stock alert popup"]');
  if (await popup.count() === 0) return;
  const before = await popup.locator('[role="status"]').count();
  const dismiss = popup.locator('button[aria-label="Dismiss alert"]');
  for (let i = 0; i < 10; i += 1) {
    if (!(await popup.isVisible()) || await dismiss.count() === 0) break;
    await dismiss.first().click();
    await page.waitForTimeout(100);
  }
  const after = await popup.locator('[role="status"]').count();
  check(`${label}: popup dismissed before asset dialog checks`, after === 0, `cards ${before} -> ${after}`);
}
try {
  await loginViaUi(page, BASE);
  const initial = await dbObj();
  const employees = initial.employees as Array<Record<string, unknown>>;
  const departments = initial.departments as Array<Record<string, unknown>>;
  const companies = initial.companies as Array<Record<string, unknown>>;
  const employee = employees.find((e) => e.status === "Active");
  const department = departments[0];
  const company = companies[0];
  if (!employee || !department || !company) throw new Error("asset E2E requires employee, department and office fixtures");

  check("asset navigation available", await clickNav("Asset Register"));
  await checkPopupBelowHeader("asset register");
  await dismissPopupIfPresent("asset register");
  let body = await page.locator("body").innerText();
  check("premium asset workspace renders", body.includes("Asset Register") && /book value in use/i.test(body) && /verification exceptions/i.test(body));
  check("asset reports are discoverable", body.includes("Reports") && !/Warranty/i.test(body));

  const name = `E2E Lifecycle Asset ${Date.now()}`;
  const serial = `E2E-LC-${Date.now()}`;
  await page.getByRole("button", { name: "Register Asset" }).click();
  const dialog = page.getByRole("dialog");
  check("registration dialog receives keyboard focus", await page.evaluate(() => {
    const active = document.querySelector('[role="dialog"]');
    return Boolean(active && active.contains(document.activeElement));
  }));
  await page.waitForTimeout(300);
  const registerViewport = page.viewportSize() ?? { width: 1280, height: 720 };
  const registerBounds = await dialog.boundingBox();
  check("registration dialog fits the viewport", Boolean(registerBounds && registerBounds.x >= -1 && registerBounds.y >= -1 && registerBounds.x + registerBounds.width <= registerViewport.width + 2 && registerBounds.y + registerBounds.height <= registerViewport.height + 2), registerBounds ? `${Math.round(registerBounds.x)},${Math.round(registerBounds.y)} ${Math.round(registerBounds.width)}x${Math.round(registerBounds.height)}` : "no box");
  await dialog.getByLabel("Asset Name *").fill(name);
  await dialog.getByLabel("Category").fill("IT Equipment");
  await dialog.getByLabel("Asset Code").fill(serial);
  await dialog.getByLabel("Office").selectOption(String(company.id));
  await dialog.getByLabel("Value of 1 unit (BDT)").fill("12500");
  await dialog.getByLabel("Condition").selectOption("Good");
  await dialog.getByRole("button", { name: "Register", exact: true }).click();

  const registered = await waitForState("asset registration", (s) => (s.assets as Array<Record<string, unknown>>).some((a) => a.serial === serial));
  const asset = (registered.assets as Array<Record<string, unknown>>).find((a) => a.serial === serial)!;
  check("asset registration creates RC-FA tag", /^RC-FA-\d{4}$/.test(String(asset.tag)), String(asset.tag));
  check("registration is recorded in lifecycle history", (asset.history as Array<Record<string, unknown>>).some((h) => h.action === "Registered"));
  body = await page.locator("body").innerText();
  check("new asset appears in register", body.includes(String(asset.tag)));

  // Units are grouped under their item; open the item to see its units.
  await page.locator("tr.rc-asset-row button[aria-expanded]").filter({ hasText: name }).first().click();
  const row = page.locator("tr.rc-asset-row").filter({ hasText: String(asset.tag) }).last();
  await row.getByRole("button", { name: "Open", exact: true }).click();
  const drawer = page.getByRole("dialog", { name });
  check("asset profile drawer opens", await drawer.isVisible());
  const drawerText = (await drawer.innerText()).toLowerCase();
  check("profile includes custody, verification and timeline", ["asset details", "current custody", "physical verification", "lifecycle history"].every((t) => drawerText.includes(t)));

  await drawer.getByRole("button", { name: "Assign" }).click();
  await drawer.getByLabel("New holder").selectOption(`e:${String(employee.id)}`);
  await drawer.getByLabel("Note").fill("Assigned during browser lifecycle check");
  await drawer.getByRole("button", { name: /Save (change|check)/ }).click();
  let current = await waitForState("assignment", (s) => (s.assets as Array<Record<string, unknown>>).find((a) => a.id === asset.id)?.status === "Assigned");
  let live = (current.assets as Array<Record<string, unknown>>).find((a) => a.id === asset.id)!;
  check("assignment updates custody and history", live.holderType === "Employee" && live.employeeId === employee.id && (live.history as Array<Record<string, unknown>>).some((h) => h.action === "Assigned"));

  await drawer.getByRole("button", { name: "Transfer" }).click();
  await drawer.getByLabel("New holder").selectOption(`d:${String(department.id)}`);
  await drawer.getByLabel("Note").fill("Transferred during browser lifecycle check");
  await drawer.getByRole("button", { name: /Save (change|check)/ }).click();
  current = await waitForState("transfer", (s) => (s.assets as Array<Record<string, unknown>>).find((a) => a.id === asset.id)?.holderType === "Department");
  live = (current.assets as Array<Record<string, unknown>>).find((a) => a.id === asset.id)!;
  check("transfer preserves status and records both holders", live.status === "Assigned" && (live.history as Array<Record<string, unknown>>).some((h) => h.action === "Transferred" && h.fromHolder && h.toHolder));

  await drawer.getByRole("button", { name: "Change condition" }).click();
  await drawer.getByLabel("New condition").selectOption("Fair");
  await drawer.getByRole("button", { name: /Save (change|check)/ }).click();
  current = await waitForState("condition", (s) => (s.assets as Array<Record<string, unknown>>).find((a) => a.id === asset.id)?.condition === "Fair");
  live = (current.assets as Array<Record<string, unknown>>).find((a) => a.id === asset.id)!;
  check("condition change leaves assigned status intact", live.status === "Assigned" && (live.history as Array<Record<string, unknown>>).some((h) => h.action === "Condition Changed"));

  await drawer.getByRole("button", { name: "Verify" }).click();
  await drawer.getByRole("button", { name: "Discrepancy", exact: true }).click();
  await drawer.getByLabel("Note").fill("Not found at recorded location");
  await drawer.getByRole("button", { name: "Save check" }).click();
  current = await waitForState("verification discrepancy", (s) => (s.assets as Array<Record<string, unknown>>).find((a) => a.id === asset.id)?.discrepancy === true);
  live = (current.assets as Array<Record<string, unknown>>).find((a) => a.id === asset.id)!;
  const verification = live.verification as Record<string, unknown> | undefined;
  check("verification sets discrepancy flag and history", verification?.result === "Discrepancy" && (live.history as Array<Record<string, unknown>>).some((h) => h.action === "Verification discrepancy"));

  await drawer.getByRole("button", { name: "Return" }).click();
  await drawer.getByLabel("Observed condition").selectOption("Good");
  await drawer.getByRole("button", { name: /Save (change|check)/ }).click();
  current = await waitForState("return", (s) => (s.assets as Array<Record<string, unknown>>).find((a) => a.id === asset.id)?.status === "In Store");
  live = (current.assets as Array<Record<string, unknown>>).find((a) => a.id === asset.id)!;
  check("return clears custody and records observed condition", live.holderType === "None" && live.condition === "Good" && (live.history as Array<Record<string, unknown>>).some((h) => h.action === "Returned to store"));

  await drawer.getByRole("button", { name: "Close asset profile" }).last().click();
  await page.getByRole("tab", { name: "Reports" }).click();
  body = await page.locator("body").innerText();
  const reportSelect = page.getByLabel("Asset report", { exact: true });
  const optionCount = await reportSelect.locator("option").count();
  check("five asset reports are available", optionCount === 5, `options=${optionCount}`);
  await reportSelect.selectOption("verification");
  await page.waitForTimeout(300);
  body = await page.locator("body").innerText();
  check("verification report surfaces the discrepancy", body.includes("Verification") && body.includes("Discrepancy"));

  const beforeStale = await dbObj();
  const stale = await api.put("/api/db", { data: { state: JSON.stringify(beforeStale), version: beforeStale.version - 1 } });
  check("stale asset state write is rejected", stale.status() >= 400, `status=${stale.status()}`);
  const afterStale = await dbObj();
  check("rejected stale write leaves state intact", afterStale.version === beforeStale.version);

  const shotDir = path.join(process.env.LOCALAPPDATA || process.env.TEMP || "", "Temp", "opencode");
  fs.mkdirSync(shotDir, { recursive: true });
  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto(BASE, { waitUntil: "networkidle" });
    check(`${viewport.width}x${viewport.height}: asset navigation available`, await clickNav("Asset Register"));
    await checkPopupBelowHeader(`${viewport.width}x${viewport.height}`);
    const alertOverlap = await page.evaluate(() => {
      const popup = document.querySelector('[aria-label="Active stock alert popup"]');
      const register = [...document.querySelectorAll("button")].find((b) => (b.textContent ?? "").includes("Register Asset"));
      if (!popup || !register || getComputedStyle(popup).display === "none") return { overlapping: false };
      const p = popup.getBoundingClientRect();
      const r = register.getBoundingClientRect();
      return { overlapping: p.left < r.right && p.right > r.left && p.top < r.bottom && p.bottom > r.top };
    });
    check(`${viewport.width}x${viewport.height}: stock popup does not cover register action`, !alertOverlap.overlapping);
    await dismissPopupIfPresent(`${viewport.width}x${viewport.height}`);
    const overflow = await page.evaluate(() => ({ document: document.documentElement.scrollWidth, viewport: window.innerWidth }));
    check(`${viewport.width}x${viewport.height}: no page-level horizontal overflow`, overflow.document <= overflow.viewport + 2, `scrollWidth=${overflow.document}, innerWidth=${overflow.viewport}`);
    const register = page.getByRole("button", { name: "Register Asset" });
    check(`${viewport.width}x${viewport.height}: register action is visible and enabled`, await register.isVisible() && await register.isEnabled());
    const firstItem = page.locator("tr.rc-asset-row button[aria-expanded='false']").first();
    if (await firstItem.count()) await firstItem.click();
    const open = page.getByRole("button", { name: "Open", exact: true });
    const openCount = await open.count();
    check(`${viewport.width}x${viewport.height}: asset row actions are rendered`, openCount > 0, `open=${openCount}`);
    if (openCount > 0) {
      await open.first().scrollIntoViewIfNeeded();
      await open.first().click();
      const profile = page.getByRole("dialog").first();
      check(`${viewport.width}x${viewport.height}: profile action is reachable`, await profile.isVisible());
      await page.waitForTimeout(350);
      const bounds = await profile.boundingBox();
      check(`${viewport.width}x${viewport.height}: profile dialog fits the viewport`, Boolean(bounds && bounds.x >= -1 && bounds.y >= -1 && bounds.x + bounds.width <= viewport.width + 2 && bounds.y + bounds.height <= viewport.height + 2), bounds ? `${Math.round(bounds.x)},${Math.round(bounds.y)} ${Math.round(bounds.width)}x${Math.round(bounds.height)}` : "no box");
      check(`${viewport.width}x${viewport.height}: focus enters the profile dialog`, await page.evaluate(() => {
        const active = document.querySelector('[role="dialog"]');
        return Boolean(active && active.contains(document.activeElement));
      }));
      await page.keyboard.press("Escape");
      check(`${viewport.width}x${viewport.height}: Escape closes the profile dialog`, await page.getByRole("dialog").count() === 0);
    }
    const afterOverflow = await page.evaluate(() => ({ document: document.documentElement.scrollWidth, viewport: window.innerWidth }));
    check(`${viewport.width}x${viewport.height}: no page-level overflow after actions`, afterOverflow.document <= afterOverflow.viewport + 2, `scrollWidth=${afterOverflow.document}, innerWidth=${afterOverflow.viewport}`);
    await page.screenshot({ path: path.join(shotDir, `asset-${viewport.width}x${viewport.height}.png`), fullPage: false });
  }

  check("no uncaught page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
  check("no browser console errors", consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));
} catch (error) {
  check("asset E2E completed without exception", false, error instanceof Error ? error.message : String(error));
} finally {
  console.log(`\n===== ASSET RESULTS: ${results.filter((r) => r.pass).length}/${results.length} passed =====`);
  await browser.close();
  process.exit(results.every((r) => r.pass) ? 0 : 1);
}
