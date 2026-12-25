if (process.env.E2E_SCRIPT_APPROVED !== "1") throw new Error("Refusing to run E2E/debug script without E2E_SCRIPT_APPROVED=1");
import { chromium } from "playwright";
import { loginViaUi, requireE2ePassword } from "./e2e-helpers.ts";
import { createIssue, stockMap, type Db } from "../lib/inventory-ops.ts";

// Explicit password requirement is checked before a browser is launched.
void requireE2ePassword();
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const results: Array<{ name: string; pass: boolean; detail?: string }> = [];
function check(name: string, pass: boolean, detail = ""): void {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
}

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ baseURL: BASE, viewport: { width: 1366, height: 768 } });
const api = page.request;

async function bodyText(): Promise<string> {
  return await page.locator("body").innerText();
}
async function clickNav(label: string): Promise<void> {
  const ok = await page.evaluate((text) => {
    const button = [...document.querySelectorAll("button")].find((b) => {
      const value = (b.textContent ?? "").trim();
      return value === text || (value.startsWith(text) && /^\d+$/.test(value.slice(text.length)));
    });
    if (!button) return false;
    button.click();
    return true;
  }, label);
  check(`navigation available: ${label}`, ok);
  await page.waitForTimeout(700);
}
async function clickTab(label: string): Promise<void> {
  const ok = await page.evaluate((text) => {
    const button = [...document.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim().startsWith(text));
    if (!button) return false;
    button.click();
    return true;
  }, label);
  check(`tab available: ${label}`, ok);
  await page.waitForTimeout(700);
}
async function dbObj(): Promise<Db & { version: number }> {
  const r = await api.get("/api/db");
  if (!r.ok) throw new Error(`db get failed ${r.status()}`);
  const payload = await r.json();
  const state = typeof payload.state === "string" ? JSON.parse(payload.state) : payload.state;
  return { ...state, version: Number(payload.version) };
}
async function putDb(state: Db, version: number): Promise<number> {
  const r = await api.put("/api/db", { data: { state: JSON.stringify(state), version } });
  return r.status();
}
async function postMonitoring(body: Record<string, unknown>): Promise<{ ok: boolean; status: number; error?: string }> {
  const r = await api.post("/api/stock-monitoring", {
    data: body,
    headers: { "Content-Type": "application/json" },
  });
  const payload = await r.json().catch(() => ({})) as { error?: string };
  return { ok: r.ok(), status: r.status(), error: payload.error };
}

try {
  await loginViaUi(page, BASE);

  await page.goto(BASE, { waitUntil: "networkidle", timeout: 20000 });
  let text = await bodyText();
  for (const removed of ["Purchase vs Issue (last 6 months)", "Received This Month (cost)", "Outstanding Employee Stock"]) {
    check(`dashboard does not render: ${removed}`, !text.includes(removed));
  }
  check("dashboard still renders retained cards", text.includes("Product Types") && text.includes("Low Stock") && text.includes("Active Employees"));
  check("sidebar uses Organization label", text.includes("Organization") && !text.includes("Companies & Offices"));

  await clickNav("Organization");
  text = await bodyText();
  check("Organization page renders", text.includes("Organization") && text.includes("Offices"));
  check("legacy office categories are not displayed", !text.includes("Corporate Office") && !text.includes("Sales Office"));
  check("office cards use unified labels", text.includes("Offices") && !text.includes("Corporate Offices") && !text.includes("Sales Offices"));

  await clickNav("Asset Register");
  text = await bodyText();
  check("asset page hides warranty copy", !/Warranty Alerts|Warranty Until|Warranty/i.test(text));
  await page.getByRole("button", { name: "Register Asset" }).click();
  const dialog = page.locator('[role="dialog"]');
  const dialogText = await dialog.innerText();
  check("asset form hides warranty field", !dialogText.includes("Warranty Until"));
  await page.keyboard.press("Escape");

  await clickNav("Inventory");
  await clickTab("Stock History");
  text = await bodyText();
  check("Stock History tab renders", text.includes("Stock History") && !text.includes("Stock Ledger"));
  check("stock adjustment reason field is hidden", !text.includes("Reason *"));

  await clickTab("Vendors");
  const heads = (await page.locator("th").allTextContents()).map((h) => h.trim());
  check("vendor table keeps Purchased column", heads.includes("Purchased"), heads.join(" | "));
  check("vendor financial columns removed", !heads.some((h) => /Returned value|Credit received|Net payable/i.test(h)), heads.join(" | "));

  await clickNav("Backup & Settings");
  text = await bodyText();
  check("settings hides approval rules and backup reminder", !text.includes("Approval Rules") && !text.includes("Backup reminder every"));
  check("settings keeps dead-stock threshold", text.includes("Dead stock after"));

  const beforeState = await dbObj();
  const stock = stockMap(beforeState.ledger);
  const product = beforeState.products
    .filter((p) => p.status === "Active")
    .map((p) => ({ product: p, qty: stock[p.id] ?? 0 }))
    .find(({ qty }) => qty >= 1)?.product;
  if (!product) throw new Error("E2E fixture has no in-stock product for notification check");
  const knownNotificationIds = new Set((beforeState.stockNotifications ?? []).map((n) => n.id));

  const confirm = await postMonitoring({
    action: "confirm-initial",
    productId: product.id,
    qty: stock[product.id],
    thresholdPercent: 100,
  });
  check("baseline confirmed through server-owned monitoring action", confirm.ok, `status=${confirm.status} ${confirm.error ?? ""}`);

  const confirmed = await dbObj();
  const user = confirmed.users.find((u) => u.role === "Super Admin");
  if (!user) throw new Error("E2E fixture has no Super Admin user");
  const issued = createIssue(confirmed, user, {
    recipientType: "Client", usage: "Office", employeeId: "", departmentId: "", officeId: "", recipientName: "UI Cleanup Check", recipientOrg: "",
    event: "", purpose: "UI cleanup dismissal fixture", date: new Date().toISOString().slice(0, 10), issuedBy: "E2E Browser User", handover: "Direct", intermediary: "", notes: "UI cleanup dismissal check",
    // Bring the product down to its minimum so it becomes a real low-stock alert.
    lines: [{ productId: product.id, qty: Math.max(1, (stock[product.id] ?? 0) - product.minStock) }],
  });
  check("real stock decrease fixture created", Boolean(issued.db.issues.find((i) => i.purpose === "UI cleanup dismissal fixture")));
  const saved = await putDb(issued.db, confirmed.version);
  check("stock decrease persisted to server", saved === 200, `status=${saved}`);

  const afterIssue = await dbObj();
  const newAlertIds = (afterIssue.stockNotifications ?? [])
    .filter((n) => n.status === "active" && n.productId === product.id && !knownNotificationIds.has(n.id))
    .map((n) => n.id);
  check("server generated a real stock alert", newAlertIds.length > 0, `alerts=${newAlertIds.length}`);

  await page.goto(BASE, { waitUntil: "networkidle", timeout: 20000 });
  const rail = page.locator('[aria-label="Active stock alerts"]');
  check("stock alert signal is present in the header", await rail.isVisible());
  const railPosition = await rail.evaluate((el) => getComputedStyle(el).position);
  check("stock alert signal stays in document flow", railPosition !== "fixed" && railPosition !== "absolute", `position=${railPosition}`);

  const popup = page.locator('[aria-label="Active stock alert popup"]');
  const status = popup.locator('[role="status"]').first();
  let popupText = "";
  let popupReady = false;
  try {
    await popup.waitFor({ state: "visible", timeout: 10000 });
    // The popup starts as a one-line summary; opening it lists one card per product.
    await popup.locator(".rc-stock-popup-summary").click();
    await status.waitFor({ state: "visible", timeout: 10000 });
    popupText = await status.innerText();
    popupReady = true;
  } catch {
    // The checks below report the missing popup without aborting the run.
  }
  check("real stock alert popup renders a status card", popupReady);
  // `innerText` reflects the popup's uppercase CSS treatment, so compare
  // case-insensitively against the authored title-case labels.
  // The most urgent alert (lowest stock at minimum) is listed first.
  const card = popup.locator('[role="status"]').filter({ hasText: product.code }).first();
  const cardText = (await card.count()) ? await card.innerText() : "";
  check("popup shows a severity level", /At minimum|Mid level/i.test(cardText), cardText.slice(0, 160) || popupText.slice(0, 160));
  check("popup shows the alerted product", cardText.includes(product.code) && cardText.includes(product.name), cardText.slice(0, 160));
  check("popup shows the current stock and the alert threshold", cardText.includes(String(product.minStock)) && new RegExp(`alert at ${product.minStock}`, "i").test(cardText), cardText.slice(0, 160));
  check("popup offers an open-product action", await card.getByRole("button", { name: new RegExp(product.name) }).count() > 0);
  const layers = await page.evaluate(() => {
    const popupEl = document.querySelector('[aria-label="Active stock alert popup"]');
    const headerEl = document.querySelector(".rc-header");
    if (!popupEl || !headerEl) return null;
    const zIndex = (el: Element) => Number.parseInt(getComputedStyle(el).zIndex, 10);
    return { popup: zIndex(popupEl), header: zIndex(headerEl) };
  });
  check("popup layer is below the header layer", Boolean(layers && Number.isFinite(layers.popup) && Number.isFinite(layers.header) && layers.popup < layers.header), layers ? `popup=${layers.popup}, header=${layers.header}` : "missing popup or header");

  const popupDismiss = popup.locator('button[aria-label="Dismiss alert"]');
  check("popup exposes a local dismiss control", await popupDismiss.count() > 0);
  if (await popupDismiss.count() > 0) {
    const cardsBefore = await popup.locator('[role="status"]').count();
    await popupDismiss.first().click();
    await page.waitForTimeout(100);
    const cardsAfter = await popup.locator('[role="status"]').count();
    check("popup dismissal hides the alert card only", cardsAfter < cardsBefore, `cards ${cardsBefore} -> ${cardsAfter}`);
  }
  const dismiss = rail.getByRole("button", { name: "Dismiss alert" });
  if (await dismiss.count() > 0) {
    await dismiss.first().click();
    await page.waitForTimeout(100);
    check("dismissal hides the header signal", await rail.count() === 0 || !(await rail.isVisible()));
  }
  await page.getByRole("button", { name: "Notifications" }).click();
  const panel = page.getByRole("dialog", { name: "Notifications" });
  check("alerts remain available in the notification center", (await panel.innerText()).includes(product.code));
  check("notification center keeps product actions", await panel.getByRole("button", { name: "Open product" }).count() > 0);
  const after = await dbObj();
  const stillActive = newAlertIds.every((id) => {
    const n = after.stockNotifications?.find((item) => item.id === id);
    return n?.status === "active" && !n.acknowledgedAt && !n.resolvedAt;
  });
  check("dismissal does not acknowledge or resolve the alert", stillActive);
  await panel.getByRole("button", { name: "Close notifications" }).click();
  check("old acknowledge control is gone", await page.getByRole("button", { name: "Acknowledge alert" }).count() === 0);
} finally {
  await browser.close();
}

const failures = results.filter((r) => !r.pass);
console.log(`\nUI cleanup E2E: ${results.length - failures.length}/${results.length} passed`);
if (failures.length) process.exitCode = 1;
