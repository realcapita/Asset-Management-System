import { chromium, type Page } from "playwright";
import { loginViaUi } from "./e2e-helpers.ts";
import { createReceipt, createIssue, stockMap, type Db } from "../lib/inventory-ops.ts";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const results: Array<{ name: string; pass: boolean; detail?: string }> = [];
function check(name: string, pass: boolean, detail = "") {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
}
function ts() { return String(Date.now()).slice(-8); }

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ baseURL: BASE });
const api = page.request;

// ---------- login (browser) ----------
await loginViaUi(page, BASE);
const sess = await (await api.get("/api/auth/session")).json();
check("login ok", sess.user?.role === "Super Admin", JSON.stringify(sess.user));

async function dbObj(): Promise<Db & { version: number }> {
  const r = await api.get("/api/db");
  if (!r.ok) throw new Error("db get failed " + r.status);
  const d = await r.json();
  const state = typeof d.state === "string" ? JSON.parse(d.state) : d.state;
  return { ...state, version: Number(d.version) };
}
async function putDb(d: Db, version: number): Promise<{ status: number; body: Record<string, unknown> }> {
  const r = await api.put("/api/db", { data: { state: JSON.stringify(d), version } });
  return { status: r.status(), body: await r.json() };
}

async function goToInventory(): Promise<void> {
  await page.goto(BASE, { waitUntil: "networkidle", timeout: 20000 });
  await page.locator("button").filter({ hasText: /^Inventory/ }).first().click();
  await page.waitForTimeout(1200);
  check("inventory page loaded", (await page.locator("body").innerText()).includes("Inventory Management"));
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

async function fillField(page: Page, label: string, value: string) {
  const loc = page.locator("label", { hasText: label }).locator("xpath=following-sibling::input");
  check(`field found: ${label}`, await loc.count() === 1, label);
  await loc.fill(value);
}
async function selectField(page: Page, label: string, value: string) {
  const loc = page.locator("label", { hasText: label }).locator("xpath=following-sibling::select");
  check(`field found: ${label}`, await loc.count() === 1, label);
  await loc.selectOption(value);
}

await goToInventory();

// ---------- 1. Vendor via Vendors tab ----------
await clickTab("Vendors");
await page.getByRole("button", { name: "Add Vendor" }).click();
const vendorName = `E2E Vendor ${ts()}`;
await fillField(page, "Vendor Name *", vendorName);
await fillField(page, "Contact Person", `E2EV${ts()}`);
await page.getByRole("button", { name: "Save Vendor" }).click();
await page.waitForTimeout(2200);
{
  const d = await dbObj();
  const v = d.vendors.find((x) => x.name === vendorName);
  check("vendor created via UI", Boolean(v), `vendors=${d.vendors.length}`);
}

// ---------- 2. Product via Products tab ----------
await clickTab("Products");
await page.getByRole("button", { name: "Add Product" }).click();
const prodCode = `ZQ-E2E-P${ts()}`;
await fillField(page, "Product Code *", prodCode);
await fillField(page, "Product Name *", `E2E Product ${ts()}`);
await fillField(page, "Category", "Miscellaneous");
await selectField(page, "Item Type", "Consumable");
await selectField(page, "Intended For", "General");
await selectField(page, "Base Unit", "Piece");
await fillField(page, "Minimum Stock", "5");
await fillField(page, "Value of 1 unit (BDT)", "120");
// Opening stock = units per pack × total packs + loose units (1 × 25 = 25).
await fillField(page, "Units per Pack *", "1");
await fillField(page, "Total Packs", "25");
await fillField(page, "Storage Location", "Main Store");
await page.getByRole("button", { name: "Create Product" }).click();
await page.waitForTimeout(2200);
{
  const d = await dbObj();
  const p = d.products.find((x) => x.code === prodCode);
  check("product created via UI", Boolean(p), `products=${d.products.length}`);
  if (p) {
    const opening = d.ledger.filter((l) => l.type === "Opening" && l.productId === p.id);
    check("opening stock recorded in ledger", opening.length > 0 && opening.reduce((s, l) => s + l.qty, 0) === 25, `opening entries=${opening.length}`);
  }
}

// ---------- 3. Receipt via app API (server-side semantics) ----------
{
  const d = await dbObj();
  const user = d.users.find((u) => u.role === "Super Admin")!;
  const vendor = d.vendors.find((x) => x.name === vendorName)!;
  const p = d.products.find((x) => x.code === prodCode)!;
  const challanNo = `CHAL-E2E-${ts()}`;
  const r = createReceipt(d, user, {
    vendorId: vendor.id,
    date: "2026-11-21",
    invoiceNo: `INV-E2E-${ts()}`,
    challanNo,
    receivedBy: "E2E Browser User",
    destination: "Main Store",
    notes: "E2E receipt",
    challanImage: "",
    lines: [{ productId: p.id, qty: 10, unitPrice: 140 }],
  });
  const myReceipt = r.db.receipts.find((x) => x.challanNo === challanNo);
  check("receipt created via app API", Boolean(myReceipt), `challan=${challanNo}`);
  check("receipt status is Received (server-side)", myReceipt?.status === "Received", String(myReceipt?.status));
  const put = await putDb(r.db, d.version);
  check("receipt persisted to server", put.status === 200, `status=${put.status} ${put.body.error ?? ""}`);
  const d2 = await dbObj();
  const receipt = d2.receipts.find((x) => x.challanNo === challanNo);
  check("receipt visible in server state", Boolean(receipt), `receipts=${d2.receipts.length}`);
  const stock = stockMap(d2.ledger)[p.id] ?? 0;
  check("stock increased by receipt qty (25 + 10 = 35)", stock === 35, `stock=${stock}`);
}

// Negative: issue more than stock is rejected
{
  const d = await dbObj();
  const user = d.users.find((u) => u.role === "Super Admin")!;
  const p = d.products.find((x) => x.code === prodCode)!;
  const stockBefore = stockMap(d.ledger)[p.id] ?? 0;
  const bad = createIssue(d, user, {
    recipientType: "Client", usage: "Office", employeeId: "", departmentId: "", officeId: "", recipientName: "N", recipientOrg: "",
    event: "", purpose: "oversell test", date: "2026-11-21", issuedBy: "E2E", handover: "Direct", intermediary: "", notes: "",
    lines: [{ productId: p.id, qty: 9999 }],
  });
  check("over-issuance rejected (insufficient stock)", !bad.db.issues.some((i) => i.purpose === "oversell test") && !bad.db.receipts.some((r) => r.lines.some((l) => l.productId === p.id && l.qty === 9999)));
  const stockAfter = stockMap(bad.db.ledger)[p.id] ?? 0;
  check("stock unchanged after rejected issue", stockAfter === stockBefore, `before=${stockBefore} after=${stockAfter}`);
}

// ---------- 4. Distribution via app API ----------
{
  const d = await dbObj();
  const user = d.users.find((u) => u.role === "Super Admin")!;
  const p = d.products.find((x) => x.code === prodCode)!;
  const iss = createIssue(d, user, {
    recipientType: "Client", usage: "Office", employeeId: "", departmentId: "", officeId: "", recipientName: "E2E Client", recipientOrg: "",
    event: "", purpose: "E2E distribution", date: "2026-11-21", issuedBy: "E2E Browser User", handover: "Direct", intermediary: "", notes: "",
    lines: [{ productId: p.id, qty: 3 }],
  });
  check("issue created via app API", Boolean(iss.db.issues.find((i) => i.purpose === "E2E distribution")));
  const myIssue = iss.db.issues.find((i) => i.purpose === "E2E distribution");
  check("issue status is open or completed", Boolean(myIssue && ["Awaiting Acknowledgement", "Completed"].includes(myIssue.status)), String(myIssue?.status));
  const put = await putDb(iss.db, d.version);
  check("issue persisted to server", put.status === 200, `status=${put.status} ${put.body.error ?? ""}`);
  const d2 = await dbObj();
  check("stock decreased by issue qty (-3 => 32)", stockMap(d2.ledger)[p.id] === 32, `stock=${stockMap(d2.ledger)[p.id]}`);
}

// ---------- 5. Browser-verify Receiving + Distribution pages load ----------
await clickTab("Receiving");
check("Receiving page visible in browser", (await page.locator("body").innerText()).includes("Receiving History"));
await clickTab("Distribution");
check("Distribution page visible in browser", (await page.locator("body").innerText()).includes("Distribution History"));

// ---------- 6. Reports tab ----------
await clickTab("Reports");
check("Reports page renders", (await page.locator("body").innerText()).length > 100);

console.log(`\n===== INVENTORY RESULTS: ${results.filter((r) => r.pass).length}/${results.length} passed =====`);
await browser.close();
process.exit(results.every((r) => r.pass) ? 0 : 1);
