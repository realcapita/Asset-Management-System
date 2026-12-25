if (process.env.E2E_SCRIPT_APPROVED !== "1") throw new Error("Refusing to run E2E/debug script without E2E_SCRIPT_APPROVED=1");
import { chromium } from "playwright";
import { loginViaUi } from "./e2e-helpers.ts";
import { normalizeDb, seedDb, todayStr } from "../lib/inventory-ops.ts";

/**
 * Seeds reference data into the disposable E2E scratch database only.
 * The setup flow deliberately starts with an empty workspace, while the
 * returns/clearance browser workflows need products, a company and an
 * assigned asset. The real Super Admin and credentials are preserved.
 */
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ baseURL: BASE });
await loginViaUi(page, BASE);

const res = await page.request.get("/api/db");
if (!res.ok) throw new Error("could not read app state");
const payload = await res.json();
const current = normalizeDb(payload.state);
if (!current) throw new Error("app state could not be normalized");
const seed = seedDb();

const fill = <T>(existing: T[], fallback: T[]): T[] => (existing.length ? existing : fallback);
// Setup already creates the 9 group companies; the demo employee joins the first
// one with a designation from that company's list (the server checks this).
const companies = fill(current.companies, seed.companies);
const home = companies[0];
const merged = {
  ...current,
  companies,
  // Departments still exist as asset and distribution holders (added in Organization).
  departments: fill(current.departments, [{ id: "d-e2e-1", companyId: home.id, code: "", name: "Administration", head: "", status: "Active" as const }]),
  employees: fill(current.employees, seed.employees.map((e) => ({ ...e, companyId: home.id, departmentId: "", designation: home.designations?.[0] ?? "" }))),
  vendors: fill(current.vendors, seed.vendors),
  products: fill(current.products, seed.products),
  ledger: fill(current.ledger, seed.ledger),
};

const employee = merged.employees.find((e) => e.status === "Active") ?? merged.employees[0];
if (!employee) throw new Error("no employee available for clearance fixture");
const asset = {
  id: `asset-e2e-${Date.now()}`,
  tag: "E2E-ASSET-001",
  name: "E2E Asset - Clearance Laptop",
  category: "IT Equipment",
  serial: "E2E-SN-001",
  vendorId: merged.vendors[0]?.id ?? "",
  companyId: merged.companies[0]?.id ?? "",
  purchaseDate: todayStr(),
  warrantyUntil: "",
  cost: 50000,
  condition: "Good",
  status: "Assigned" as const,
  holderType: "Employee" as const,
  employeeId: employee.id,
  departmentId: "",
  image: "",
  notes: "E2E clearance fixture",
  history: [{ date: todayStr(), action: "Assigned to employee", by: "E2E", note: "Fixture", employeeId: employee.id }],
};
merged.assets = [...merged.assets.filter((a) => !String(a.name).startsWith("E2E Asset")), asset];

const put = await page.request.put("/api/db", {
  data: { state: JSON.stringify(merged), version: Number(payload.version) },
});
if (!put.ok) {
  console.log("fixture seed failed:", put.status(), (await put.text()).slice(0, 300));
  await browser.close();
  process.exit(1);
}
console.log(`fixtures seeded: products=${merged.products.length} employees=${merged.employees.length} assets=${merged.assets.length}`);
await browser.close();
