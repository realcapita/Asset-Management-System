if (process.env.E2E_SCRIPT_APPROVED !== "1") throw new Error("Refusing to run E2E/debug script without E2E_SCRIPT_APPROVED=1");
import { chromium } from "playwright";
import { loginViaUi } from "./e2e-helpers.ts";

/** Verifies E2E state survived a full application process restart on PostgreSQL. */
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ baseURL: BASE });
await loginViaUi(page, BASE);
const r = await page.request.get("/api/db");
if (!r.ok) {
  console.log("restart db read failed:", r.status());
  await browser.close();
  process.exit(1);
}
const payload = await r.json();
const state = typeof payload.state === "string" ? JSON.parse(payload.state) : payload.state;
const checks = [
  ["admin user persisted", Array.isArray(state.users) && state.users.some((u: { role?: string }) => u.role === "Super Admin")],
  ["products persisted", Array.isArray(state.products) && state.products.length > 0],
  ["vendors persisted", Array.isArray(state.vendors) && state.vendors.length > 0],
  ["ledger persisted", Array.isArray(state.ledger) && state.ledger.length > 0],
  ["employee return persisted", Array.isArray(state.returns) && state.returns.length > 0],
  ["clearance outcome persisted", Array.isArray(state.employees) && state.employees.some((e: { status?: string }) => e.status === "Left")],
] as const;
for (const [name, ok] of checks) console.log(`${ok ? "PASS" : "FAIL"}  ${name}`);
await browser.close();
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
