if (process.env.E2E_SCRIPT_APPROVED !== "1") throw new Error("Refusing to run E2E/debug script without E2E_SCRIPT_APPROVED=1");
import { chromium } from "playwright";
import { loginViaUi } from "./e2e-helpers.ts";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const results: Array<{ name: string; pass: boolean; detail?: string }> = [];
function check(name: string, pass: boolean, detail = "") {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
}

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ baseURL: BASE });
const consoleErrors: string[] = [];
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
const api = page.request;

const sessionState = async () => {
  const r = await api.get("/api/auth/session");
  return { status: r.status(), json: await r.json().catch(() => null) };
};

/* ---------------- Login (already-set-up scratch) ---------------- */

await page.goto(BASE, { waitUntil: "networkidle", timeout: 30000 });
await page.locator("#login-identifier").waitFor({ timeout: 10000 });
check("login form visible", true);
check("login uses professional username/email identity", await page.locator("#login-identifier").count() === 1);

await loginViaUi(page, BASE);
const sess = await sessionState();
check("session user is Super Admin", sess.json?.user?.role === "Super Admin", JSON.stringify(sess.json));
check("session name is MD / Super Admin", sess.json?.user?.name?.includes("MD"), JSON.stringify(sess.json?.user));

await page.waitForFunction(() => document.body.innerText.length > 300, { timeout: 15000 });
const dashText = await page.locator("body").innerText();
check("dashboard shows nav (Organization, Employees, Assets, Inventory)", /Organization|Employees|Asset Register|Inventory/.test(dashText));

// Direct URL access while authenticated stays in
await page.goto(BASE, { waitUntil: "networkidle", timeout: 20000 });
const sessAfterNav = await sessionState();
check("session persists across reload", sessAfterNav.json?.user?.role === "Super Admin");

/* ---------------- Logout returns to login ---------------- */

const logoutRes = await api.post("/api/auth/logout", {});
check("logout returns ok", await logoutRes.ok());
const sessAfterLogout = await sessionState();
check("session gone after logout", !sessAfterLogout.json?.user, JSON.stringify(sessAfterLogout.json));

await page.goto(BASE, { waitUntil: "networkidle", timeout: 15000 });
await page.locator("#login-identifier").waitFor({ timeout: 8000 });
check("login form visible again after logout", true);

/* ---------------- Wrong password is rejected ---------------- */

await page.locator("#login-identifier").fill("owner");
await page.locator("#login-password").fill("WrongPassw0rd!");
await page.getByRole("button", { name: "Sign in" }).click();
await page.waitForTimeout(2000);
const sessBad = await sessionState();
check("wrong password rejected", !sessBad.json?.user, JSON.stringify(sessBad.json));

// Sign back in with the right password
await loginViaUi(page, BASE);
const sessBack = await sessionState();
check("re-sign in after wrong password works", sessBack.json?.user?.role === "Super Admin", JSON.stringify(sessBack.json));

/* ---------------- Unauthorized API access ---------------- */

// Use a cookie-free context: page.request shares the signed-in page's cookies.
const anonCtx = await browser.newContext({ baseURL: BASE });
const noSess = await anonCtx.request.get("/api/auth/session");
const noSessBody = await noSess.json().catch(() => null);
check("anonymous /api/auth/session returns no user", !noSessBody?.user, JSON.stringify(noSessBody));

const unauthTable = await anonCtx.request.get("/api/db?action=table&table=users");
check("unauthorized /api/db returns 401 or 403", [401, 403].includes(unauthTable.status()), `status=${unauthTable.status()}`);
await anonCtx.close();

/* ---------------- Logout via UI-visible behavior ---------------- */

// Direct URL while authenticated stays in; then logout clears it.
const logoutRes2 = await api.post("/api/auth/logout", {});
check("second logout ok", await logoutRes2.ok());
const sessFinal = await sessionState();
check("session gone after final logout", !sessFinal.json?.user);

await page.goto(BASE, { waitUntil: "networkidle", timeout: 15000 });
const bodyFinal = await page.locator("body").innerText();
check("after logout: sign-in form visible", /Sign in|First-time setup/.test(bodyFinal));

console.log(`\n===== AUTH RESULTS: ${results.filter((r) => r.pass).length}/${results.length} passed =====`);
await page.screenshot({ path: "../auth-e2e.png", fullPage: false });
if (consoleErrors.length) console.log("console errors:", consoleErrors.slice(0, 5));
await browser.close();
process.exit(results.every((r) => r.pass) ? 0 : 1);
