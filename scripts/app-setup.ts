if (process.env.E2E_SCRIPT_APPROVED !== "1") throw new Error("Refusing to run E2E/debug script without E2E_SCRIPT_APPROVED=1");
import { chromium } from "playwright";
import { E2E_USERNAME, requireE2ePassword } from "./e2e-helpers.ts";
const E2E_PASSWORD = requireE2ePassword();
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ baseURL: BASE });
await page.goto(BASE, { waitUntil: "networkidle", timeout: 30000 });
await page.locator("#setup-companyName").waitFor({ timeout: 10000 });
console.log("setup form visible");

await page.locator("#setup-companyName").fill("E2E Test Company");
await page.locator("#setup-fullName").fill("MD / Super Admin");
await page.locator("#setup-username").fill(E2E_USERNAME);
await page.locator("#setup-email").fill("owner@e2e.local");
await page.locator("#setup-password").fill(E2E_PASSWORD);
await page.locator("#setup-confirm").fill(E2E_PASSWORD);
const SETUP_CODE = process.env.E2E_SETUP_CODE ?? "";
if (!SETUP_CODE) throw new Error("E2E_SETUP_CODE is required (the launcher passes the server's SETUP_CODE).");
// A wrong setup code must be refused and must not create the administrator.
await page.locator("#setup-code").fill("wrong-code-000000");
await page.getByRole("button", { name: "Create administrator" }).click();
await page.getByRole("alert").filter({ hasText: "Wrong setup code." }).waitFor({ timeout: 10000 });
const before = await (await page.request.get("/api/auth/session")).json();
if (before.setupNeeded !== true) throw new Error("wrong setup code must not finish setup");
console.log("wrong setup code rejected");
await page.locator("#setup-code").fill(SETUP_CODE);
await page.getByRole("button", { name: "Create administrator" }).click();
await page.waitForTimeout(3000);
const session = await (await page.request.get("/api/auth/session")).json();
console.log("session role:", session.user?.role, "name:", session.user?.name);
if (session.user?.role !== "Super Admin") {
  console.log("SETUP FAILED");
  await browser.close();
  process.exit(1);
}
console.log("setup ok, dashboard ready:", (await page.locator("body").innerText()).includes("Inventory"));
await browser.close();
