import { chromium, type Locator } from "playwright";
import { loginViaUi } from "./e2e-helpers.ts";
import { createIssue, employeePossession, type Db } from "../lib/inventory-ops.ts";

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
check("login ok", sess.user?.role === "Super Admin");

async function dbObj(): Promise<Db & { version: number }> {
  const r = await api.get("/api/db");
  const d = await r.json();
  return { ...(typeof d.state === "string" ? JSON.parse(d.state) : d.state), version: Number(d.version) };
}
async function putDb(d: Db, version: number): Promise<number> {
  const r = await api.put("/api/db", { data: { state: JSON.stringify(d), version } });
  return r.status();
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

async function fillField(label: string, value: string) {
  const loc = page.locator("label", { hasText: label }).locator("xpath=following-sibling::input");
  check(`field found: ${label}`, await loc.count() === 1, label);
  await loc.fill(value);
}
async function selectField(label: string, labelToSelect: string) {
  const loc = page.locator("label", { hasText: label }).locator("xpath=following-sibling::select");
  check(`field found: ${label}`, await loc.count() === 1, label);
  await loc.selectOption({ label: labelToSelect });
}

async function selectOptionIn(form: Locator, match: string): Promise<boolean> {
  const selects = await form.locator("select").all();
  for (const sel of selects) {
    const opts = await sel.locator("option").allTextContents();
    const idx = opts.findIndex((o) => o.includes(match));
    if (idx >= 0) { await sel.selectOption({ index: idx }); return true; }
  }
  return false;
}

// ---------- 0. Create employee via browser + issue IT-001 (Reusable Asset) via API ----------
const empName = `E2E Returner ${ts()}`;
{
  await clickTab("Employees");
  await page.getByRole("button", { name: "Add Employee" }).click();
  await fillField("Employee ID *", `EMP-E2E-RET-${ts().slice(-4)}`);
  await fillField("Name *", empName);
  await selectField("Company *", "RC Property Development Limited");
  // The designation list depends on the chosen company.
  await selectField("Designation", "Project Manager");
  await page.getByRole("button", { name: "Save" }).click();
  await page.waitForTimeout(2200);
  const d = await dbObj();
  const emp = d.employees.find((e) => e.name === empName);
  check("employee created via browser", Boolean(emp), `employees=${d.employees.length}`);

  // Issue the reusable asset (Office Laptop, IT-001) to the employee via app API
  const user = d.users.find((u) => u.role === "Super Admin")!;
  const it001 = d.products.find((p) => p.code === "IT-001")!;
  const iss = createIssue(d, user, {
    recipientType: "Employee", usage: "Office", employeeId: emp!.id, departmentId: "", officeId: "", recipientName: "", recipientOrg: "",
    event: "E2E Returner fixture", purpose: "E2E", date: "2026-11-21", issuedBy: "E2E", handover: "Direct", intermediary: "", notes: "",
    lines: [{ productId: it001.id, qty: 1 }],
  });
  const put = await putDb(iss.db, d.version);
  check("fixture issue persisted (IT-001 → employee)", put === 200);
  const d2 = await dbObj();
  const possession = employeePossession(d2, emp!.id);
  const openLine = possession.find((r) => r.product?.code === "IT-001");
  check("employee holds reusable item in possession", Boolean(openLine && openLine.open > 0), `open=${openLine?.open}`);
}

// ---------- 1. Employee return via browser ----------
await clickTab("Inventory");
await clickTab("Returns");
const form = page.locator("section", { hasText: "Record a Return" }).locator("form");
check("returns form visible", await form.count() === 1);
check("employee selected in return form", await selectOptionIn(form, empName));
// The product options are derived from the selected employee's possession and
// render asynchronously; wait for the held item to appear before selecting it.
await page.waitForFunction(() => [...document.querySelectorAll("option")].some((o) => (o.textContent ?? "").includes("IT-001")), { timeout: 8000 }).catch(() => {});
// Line editor: product + qty (default 1)
const it001Picked = await selectOptionIn(form, "IT-001");
check("reusable asset selectable in returns line editor", it001Picked);
await form.locator("input[type=number]").first().fill("1");
await fillField("Received By *", "E2E Browser User");
await form.getByRole("button", { name: "Record Employee Return" }).click();
await page.waitForTimeout(2500);

// ---------- 2. Verify via API ----------
{
  const d = await dbObj();
  const emp = d.employees.find((e) => e.name === empName)!;
  const it001Id = d.products.find((p) => p.code === "IT-001")?.id;
  const returns = d.returns.filter((r) => r.employeeId === emp.id && r.source === "Employee");
  check("employee return recorded via UI", returns.length > 0, `returns=${d.returns.length}`);
  check("return line references IT-001", Boolean(it001Id) && returns.some((r) => r.lines.some((l) => l.productId === it001Id)));
  const possession = employeePossession(d, emp.id);
  const openLine = possession.find((r) => r.product?.code === "IT-001");
  check("possession updated after employee return (not outstanding)", !openLine || (openLine.open ?? 0) <= 0, `open=${openLine?.open ?? "absent"}`);
}

console.log(`\n===== RETURNS RESULTS: ${results.filter((r) => r.pass).length}/${results.length} passed =====`);
await browser.close();
process.exit(results.every((r) => r.pass) ? 0 : 1);
