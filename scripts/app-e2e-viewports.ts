if (process.env.E2E_SCRIPT_APPROVED !== "1") throw new Error("Refusing to run E2E/debug script without E2E_SCRIPT_APPROVED=1");
import fs from "node:fs";
import path from "node:path";
import { chromium, type Page } from "playwright";
import { E2E_USERNAME, loginViaUi, requireE2ePassword } from "./e2e-helpers.ts";

// Explicit password requirement is checked before a browser is launched.
void requireE2ePassword();
const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const SHOT_DIR = process.env.E2E_SCREENSHOT_DIR
  ? path.resolve(process.env.E2E_SCREENSHOT_DIR)
  : path.join(process.env.LOCALAPPDATA || process.cwd(), "Temp", "real-capita-ims-premium-redesign");
const VIEWPORTS = [
  { width: 1920, height: 1080 },
  { width: 1600, height: 900 },
  { width: 1366, height: 768 },
  { width: 1024, height: 768 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
  { width: 360, height: 800 },
] as const;
const VIEWS = [
  {
    nav: "Dashboard", expected: "Inventory",
    also: ["Product Types", "Low Stock", "Active Employees"],
    absent: ["Purchase vs Issue (last 6 months)", "Received This Month (cost)", "Outstanding Employee Stock", "Companies & Offices"],
  },
  {
    nav: "Organization", expected: "Organization",
    also: ["Offices"],
    absent: ["Corporate Offices", "Sales Offices", "Warehouses", "Other Offices"],
  },
  { nav: "Employees", expected: "Employees", also: [], absent: [] },
  {
    nav: "Asset Register", expected: "Asset Register",
    also: [],
    absent: ["Warranty Alerts", "Warranty Until", "Warranty"],
  },
  {
    nav: "Inventory", expected: "Inventory Management",
    also: [],
    absent: ["Stock Ledger"],
  },
  {
    nav: "Backup & Settings", expected: "Backup & Settings",
    also: ["Dead stock after"],
    absent: ["Approval Rules", "Backup reminder every"],
  },
] as const;

const results: Array<{ name: string; pass: boolean; detail?: string }> = [];
function check(name: string, pass: boolean, detail = ""): void {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
}

async function clickNav(page: Page, label: string): Promise<boolean> {
  return await page.evaluate((text) => {
    const button = [...document.querySelectorAll("button")].find((b) => {
      const label = (b.textContent ?? "").trim();
      // Navigation buttons with a count append a badge with no whitespace in
      // the DOM textContent, e.g. "Inventory12" for a badge value of 12.
      return label === text || (label.startsWith(text) && /^\d+$/.test(label.slice(text.length)));
    });
    if (!button) return false;
    button.click();
    return true;
  }, label);
}

async function clickTab(page: Page, label: string): Promise<boolean> {
  return await page.evaluate((text) => {
    const button = [...document.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim().startsWith(text));
    if (!button) return false;
    button.click();
    return true;
  }, label);
}

fs.mkdirSync(SHOT_DIR, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  for (const viewport of VIEWPORTS) {
    const label = `${viewport.width}x${viewport.height}`;
    const context = await browser.newContext({ baseURL: BASE, viewport });
    const page = await context.newPage();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
    page.on("pageerror", (e) => pageErrors.push(e.message));

    try {
      await loginViaUi(page, BASE);
      const session = await (await page.request.get("/api/auth/session")).json();
      check(`${label}: signed in as Super Admin`, session?.user?.role === "Super Admin", JSON.stringify(session?.user ?? null));
      const shell = await page.evaluate(() => {
        const header = document.querySelector(".rc-header");
        const rect = header?.getBoundingClientRect();
        return rect ? { top: rect.top, height: rect.height } : null;
      });
      check(
        `${label}: shell header starts at the viewport top`,
        Boolean(shell && Math.abs(shell.top) <= 1 && shell.height > 0),
        shell ? `top=${shell.top}, height=${shell.height}` : "missing header",
      );

      for (const view of VIEWS) {
        const clicked = await clickNav(page, view.nav);
        check(`${label}: ${view.nav} navigation available`, clicked);
        if (!clicked) continue;
        await page.waitForTimeout(600);
        const body = await page.locator("body").innerText();
        check(`${label}: ${view.nav} content rendered`, body.includes(view.expected));
        for (const also of view.also) {
          check(`${label}: ${view.nav} retains ${also}`, body.includes(also));
        }
        for (const absent of view.absent) {
          check(`${label}: ${view.nav} hides ${absent}`, !body.includes(absent));
        }
        const overflow = await page.evaluate(() => ({
          document: document.documentElement.scrollWidth,
          viewport: window.innerWidth,
        }));
        check(
          `${label}: ${view.nav} has no page-level horizontal overflow`,
          overflow.document <= overflow.viewport + 2,
          `scrollWidth=${overflow.document}, innerWidth=${overflow.viewport}`,
        );
        const slug = view.nav.toLowerCase().replace(/[^a-z0-9]+/g, "-");
        await page.screenshot({ path: path.join(SHOT_DIR, `${slug}-${label}.png`), fullPage: false });
        if (view.nav === "Inventory") {
          const historyClicked = await clickTab(page, "Stock History");
          check(`${label}: Stock History tab available`, historyClicked);
          if (historyClicked) {
            await page.waitForTimeout(400);
            const history = await page.locator("body").innerText();
            check(`${label}: Stock History replaces Stock Ledger`, history.includes("Stock History") && !history.includes("Stock Ledger"));
            check(`${label}: stock adjustment reason hidden`, !history.includes("Reason *"));
          }
          const vendorsClicked = await clickTab(page, "Vendors");
          check(`${label}: Vendors tab available`, vendorsClicked);
          if (vendorsClicked) {
            await page.waitForTimeout(400);
            const heads = (await page.locator("th").allTextContents()).map((h) => h.trim());
            check(`${label}: vendor Purchased column retained`, heads.includes("Purchased"), heads.join(" | "));
            check(`${label}: vendor financial columns hidden`, !heads.some((h) => /Returned value|Credit received|Net payable/i.test(h)), heads.join(" | "));
          }
        }
      }
      check(`${label}: no uncaught page errors`, pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
      check(`${label}: no browser console errors`, consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));
    } finally {
      await context.close();
    }
  }
} finally {
  await browser.close();
}

console.log(`\n===== VIEWPORT RESULTS: ${results.filter((r) => r.pass).length}/${results.length} passed =====`);
if (results.some((r) => !r.pass)) {
  console.log("username:", E2E_USERNAME);
  process.exit(1);
}
