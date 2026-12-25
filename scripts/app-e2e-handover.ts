if (process.env.E2E_SCRIPT_APPROVED !== "1") throw new Error("Refusing to run E2E/debug script without E2E_SCRIPT_APPROVED=1");
/**
 * Browser checks for the owner's handover requirements: offices and
 * designations, employees in all 9 companies, asset codes, Excel/PDF exports
 * (with Bangla text), users and permissions, uploads, dashboard, search, audit
 * log, two users saving at once and a lost connection during a save.
 *
 * Runs only against the disposable E2E database started by run-browser-e2e.mjs.
 * One headless browser; it is closed at the end.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { chromium, type BrowserContext, type Page } from "playwright";
import { unzipSync, strFromU8 } from "fflate";
import { E2E_USERNAME, loginViaUi, requireE2ePassword } from "./e2e-helpers.ts";
import { GROUP_COMPANIES, companyDesignations } from "../lib/org-rules.ts";
import { createAdjustment, createReceipt, createVendorReturn, stockMap, type Db } from "../lib/inventory-ops.ts";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const results: { name: string; pass: boolean; detail?: string }[] = [];
function check(name: string, pass: boolean, detail = "") {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), "rcims-e2e-handover-"));
const BANGLA = "ল্যাপটপ কম্পিউটার";

const browser = await chromium.launch({ headless: true });
const ctxA = await browser.newContext({ baseURL: BASE, acceptDownloads: true, viewport: { width: 1440, height: 900 } });
const page = await ctxA.newPage();
const pageErrors: string[] = [];
page.on("pageerror", (e) => pageErrors.push(e.message));
const consoleLines: string[] = [];
page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") consoleLines.push(m.text().slice(0, 300)); });

async function dbObj(p: Page = page): Promise<Db & { version: number }> {
  const res = await p.request.get("/api/db");
  const body = await res.json();
  return { ...(JSON.parse(body.state) as Db), version: Number(body.version) };
}
async function putDb(d: Db, version: number, p: Page = page) {
  const res = await p.request.put("/api/db", { data: { state: JSON.stringify(d), version } });
  return { status: res.status(), body: await res.json().catch(() => ({})) as { error?: string } };
}
async function clickNav(p: Page, label: string) {
  const ok = await p.evaluate((text) => {
    // A nav item may carry a count badge ("Inventory3").
    const b = [...document.querySelectorAll("button")].find((x) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\d*$`).test((x.textContent ?? "").trim()));
    b?.click();
    return Boolean(b);
  }, label);
  await p.waitForTimeout(700);
  return ok;
}
async function clickTab(p: Page, name: string) {
  const ok = await p.evaluate((n) => {
    const b = [...document.querySelectorAll("button")].find((x) => (x.textContent ?? "").trim().startsWith(n));
    b?.click();
    return Boolean(b);
  }, name);
  await p.waitForTimeout(700);
  return ok;
}
/** Waits until the background save has finished. */
async function settle(p: Page = page) {
  await p.waitForTimeout(400);
  await p.waitForFunction(() => !document.body.innerText.includes("Saving..."), undefined, { timeout: 15000 }).catch(() => {});
  await p.waitForTimeout(300);
}
async function toastText(p: Page = page) {
  await p.waitForTimeout(500);
  return p.locator("body").innerText();
}

/** Reads the first sheet of a downloaded .xlsx as rows of text. */
function readXlsx(file: string): string[][] {
  const zip = unzipSync(new Uint8Array(fs.readFileSync(file)));
  const shared = zip["xl/sharedStrings.xml"] ? [...strFromU8(zip["xl/sharedStrings.xml"]).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join("")) : [];
  const sheetName = Object.keys(zip).find((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k))!;
  const xml = strFromU8(zip[sheetName]);
  const decode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  return [...xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((row) =>
    [...row[1].matchAll(/<c([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)].map((c) => {
      const attrs = c[1];
      const inner = c[2] ?? "";
      const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? /<t[^>]*>([\s\S]*?)<\/t>/.exec(inner)?.[1] ?? "";
      return decode(/t="s"/.test(attrs) ? shared[Number(v)] ?? "" : v);
    }));
}

/**
 * Uses one Export menu: downloads the Excel file and captures the PDF page
 * (the print window is stubbed; the same page is then saved as a real PDF).
 */
async function exportBoth(label: string, menuButton: ReturnType<Page["locator"]>, filePrefix: string) {
  await menuButton.click();
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 15000 }).catch(async (e) => {
      const alerts = await page.locator("[role=alert]").allInnerTexts().catch(() => []);
      const exportButtons = await page.getByRole("button", { name: "Export" }).count();
      const items = await page.getByRole("menuitem").allInnerTexts().catch(() => []);
      const h1 = await page.locator("h1").allInnerTexts().catch(() => []);
      console.log(`DEBUG ${label}: alerts=${JSON.stringify(alerts)} console=${JSON.stringify(consoleLines.slice(-5))} exportButtons=${exportButtons} menuitems=${JSON.stringify(items)} h1=${JSON.stringify(h1)}`);
      throw e;
    }),
    page.getByRole("menuitem", { name: /Excel/ }).click(),
  ]);
  const xlsx = path.join(OUT, download.suggestedFilename());
  await download.saveAs(xlsx);
  const rows = readXlsx(xlsx);
  check(`${label}: Excel file has the right name and date`, download.suggestedFilename().startsWith(filePrefix) && /-\d{4}-\d{2}-\d{2}\.xlsx$/.test(download.suggestedFilename()), download.suggestedFilename());
  check(`${label}: Excel has a heading row and data`, rows.length >= 1 && rows[0].length > 1, `rows=${rows.length}`);

  await page.evaluate(() => {
    const w = window as unknown as { __printed?: string[] };
    w.__printed = [];
    const orig = HTMLIFrameElement.prototype.focus;
    void orig;
    const observer = new MutationObserver(() => {
      for (const f of document.querySelectorAll("iframe")) {
        const win = f.contentWindow as (Window & { __stubbed?: boolean }) | null;
        if (win && !win.__stubbed) {
          win.__stubbed = true;
          win.print = () => { w.__printed!.push(win.document.documentElement.outerHTML); };
        }
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  await menuButton.click();
  await page.getByRole("menuitem", { name: /PDF/ }).click();
  await page.waitForFunction(() => ((window as unknown as { __printed?: string[] }).__printed ?? []).length > 0, undefined, { timeout: 10000 }).catch(() => {});
  const html = await page.evaluate(() => ((window as unknown as { __printed?: string[] }).__printed ?? [])[0] ?? "");
  const pdfRows = (html.match(/<tr>/g) ?? []).length - 1;
  check(`${label}: PDF page has the same rows as Excel`, html.length > 0 && pdfRows === Math.max(1, rows.length - 1), `pdf rows=${pdfRows}, excel data rows=${rows.length - 1}`);
  check(`${label}: PDF page has title, date and page numbers`, /<h1>/.test(html) && /Printed/.test(html) && /counter\(page\)/.test(html));
  return { rows, html };
}

/** Saves a captured print page as a real PDF with headless Chromium and returns its path. */
async function savePdf(name: string, html: string) {
  const p = await ctxA.newPage();
  await p.setContent(html, { waitUntil: "load" });
  const file = path.join(OUT, `${name}.pdf`);
  await p.pdf({ path: file, preferCSSPageSize: true, printBackground: true });
  await p.screenshot({ path: path.join(OUT, `${name}.png`) });
  await p.close();
  return file;
}

let ctxB: BrowserContext | undefined;
try {
  await loginViaUi(page, BASE);

  /* ---------- 1. Users, passwords and permissions ---------- */
  {
    const receptionPw = `Rcp-${crypto.randomBytes(9).toString("base64url")}`;
    const newPw = `Rcp2-${crypto.randomBytes(9).toString("base64url")}`;
    check("nav: Users & Access opens", await clickNav(page, "Users & Access"));
    const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Create account" }) });
    await form.getByLabel("Full name *").fill("Front Desk");
    await form.getByLabel("Role *").selectOption("Receptionist");
    await form.getByLabel("Username *").fill("frontdesk");
    await form.getByLabel("Email *").fill("frontdesk@example.com");
    await form.getByLabel("Initial password * (temporary)").fill(receptionPw);
    await form.getByRole("button", { name: "Create account" }).click();
    await page.waitForTimeout(1500);
    // Shown at once (not only after the 8-second background refresh).
    check("receptionist account created and listed at once", (await page.locator("body").innerText()).includes("frontdesk"));

    ctxB = await browser.newContext({ baseURL: BASE });
    const r = await ctxB.newPage();
    await r.goto(BASE, { waitUntil: "networkidle" });
    await r.locator("#login-identifier").fill("frontdesk");
    await r.locator("#login-password").fill("wrong-password-1");
    await r.getByRole("button", { name: "Sign in" }).click();
    await r.waitForTimeout(1200);
    check("wrong password is rejected", await r.locator("#login-password").isVisible() && (await r.locator("p[role=alert]").count()) > 0);
    await r.locator("#login-password").fill(receptionPw);
    await r.getByRole("button", { name: "Sign in" }).click();
    await r.locator("#change-current").waitFor({ timeout: 10000 });
    check("temporary password forces a password change", true);
    await r.locator("#change-current").fill(receptionPw);
    await r.locator("#change-password").fill(newPw);
    await r.locator("#change-confirm").fill(`${newPw}x`);
    await r.getByRole("button", { name: "Save password" }).click();
    await r.waitForTimeout(500);
    check("mismatched new passwords show an error", (await r.locator("p[role=alert]").first().innerText()).includes("do not match"));
    await r.locator("#change-confirm").fill(newPw);
    await r.getByRole("button", { name: "Save password" }).click();
    await r.waitForFunction(() => document.body.innerText.includes("Inventory"), undefined, { timeout: 15000 });
    check("password change signs the user in", true);
    const nav = await r.locator("body").innerText();
    check("receptionist does not see Users & Access or Audit Log", !nav.includes("Users & Access") && !nav.includes("Audit Log"));
    const backup = await r.request.get("/api/db?action=backup");
    check("receptionist cannot download a backup (server)", backup.status() === 403 || backup.status() === 401, `status=${backup.status()}`);
    const state = await dbObj(r);
    const escalated = { ...state, users: state.users.map((u) => (u.username === "frontdesk" ? { ...u, role: "Super Admin" as const } : u)) };
    const esc = await putDb(escalated, state.version, r);
    const after = await dbObj();
    check("receptionist cannot make itself Super Admin (server)", after.users.find((u) => u.username === "frontdesk")?.role === "Receptionist", `save status=${esc.status}`);
    // Sign out, then the old password no longer works and the new one does.
    await r.getByRole("button", { name: /Sign out|Logout|Log out/ }).first().click().catch(() => {});
    await r.waitForTimeout(800);
    const session = await (await r.request.get("/api/auth/session")).json();
    check("sign out ends the session", !session.user);
    await r.close();
    // The receptionist's save above changed the data version behind this tab.
    // Wait for the app's own background refresh (8 s) so the next admin save
    // starts from the latest version (conflicts are tested in section 9).
    await page.waitForTimeout(9000);
  }

  /* ---------- 2. Offices, companies, types and designations ---------- */
  {
    check("nav: Organization opens", await clickNav(page, "Organization"));
    let body = await page.locator("body").innerText();
    check("all 9 group companies are listed", GROUP_COMPANIES.every((c) => body.includes(c.name)));
    const d0 = await dbObj();
    check("each company has its type and designations", GROUP_COMPANIES.every((g) => {
      const c = d0.companies.find((x) => x.name === g.name);
      return Boolean(c && c.type === g.type && c.code === g.code && companyDesignations(d0.companies, c.id).length === g.designations.length);
    }));

    // Another office of an existing company: type and designations follow the company.
    await page.getByRole("button", { name: "Add Office" }).click();
    await page.getByLabel("Office Name", { exact: true }).selectOption("RC Holdings Limited");
    check("picking a company fills its Office Type", (await page.getByLabel("Office Type", { exact: true }).inputValue()) === "Real Estate / Holdings");
    const badges = await page.getByTestId("company-designations").locator("span").count();
    check("picking a company shows its designations", badges === 16, `badges=${badges}`);
    await page.getByLabel("Unique Code *").fill("RCHL");
    await page.getByRole("button", { name: "Create Office" }).click();
    await page.waitForTimeout(800);
    check("duplicate office code is rejected", (await toastText()).includes("already used by another office") && (await dbObj()).companies.length === d0.companies.length);
    await page.getByLabel("Unique Code *").fill("rchl-ban");
    await page.getByLabel("Location").fill("Banani");
    await page.getByLabel("Add designations").fill("Fleet Officer\nDirector");
    await page.getByRole("button", { name: "Create Office" }).click();
    await settle();
    let d = await dbObj();
    const ban = d.companies.find((c) => c.code === "RCHL-BAN");
    if (!ban) {
      const alerts = await page.locator("[role=alert], [role=status], .rc-toast, [aria-live]").allInnerTexts().catch(() => []);
      console.log("DEBUG office save:", JSON.stringify(alerts).slice(0, 600), "| form open:", await page.getByRole("button", { name: "Create Office" }).count(), "| code field:", await page.getByLabel("Unique Code *").inputValue().catch(() => "n/a"));
    }
    check("second office of a company saved (code upper-cased)", Boolean(ban && ban.name === "RC Holdings Limited" && ban.type === "Real Estate / Holdings"));
    const shared = ban ? companyDesignations(d.companies, ban.id) : [];
    check("new designation added once and shared by the company's offices", shared.includes("Fleet Officer") && shared.filter((x) => x.toLowerCase() === "director").length === 1, `count=${shared.length}`);

    // A brand-new company with a new type.
    await page.getByRole("button", { name: "Add Office" }).click();
    await page.getByLabel("Office Name", { exact: true }).selectOption("__new");
    await page.getByLabel("New company name").fill("RC Test Ventures");
    await page.getByLabel("Unique Code *").fill("RCTV");
    await page.getByLabel("Office Type", { exact: true }).selectOption("__new");
    await page.getByLabel("New office type").fill("Test Services");
    await page.getByRole("button", { name: "Create Office" }).click();
    await page.waitForTimeout(800);
    check("a new company needs designations", (await toastText()).includes("designations") && !(await dbObj()).companies.some((c) => c.code === "RCTV"));
    await page.getByLabel("Designations", { exact: true }).fill("Manager\nClerk");
    await page.getByRole("button", { name: "Create Office" }).click();
    await settle();
    d = await dbObj();
    const tv = d.companies.find((c) => c.code === "RCTV");
    check("new company with a new office type is created", Boolean(tv && tv.type === "Test Services" && companyDesignations(d.companies, tv.id).join() === "Manager,Clerk"));

    // Edit code and name.
    const card = page.locator("div").filter({ hasText: /^RC Test Ventures/ }).filter({ has: page.getByRole("button", { name: "Edit" }) }).last();
    await card.getByRole("button", { name: "Edit" }).first().click();
    await page.getByLabel("Office Name", { exact: true }).fill("RC Test Ventures Ltd");
    await page.getByLabel("Unique Code *").fill("RCTV2");
    await page.getByRole("button", { name: "Save Changes" }).click();
    await settle();
    d = await dbObj();
    check("office code and name can be edited", d.companies.some((c) => c.id === tv?.id && c.code === "RCTV2" && c.name === "RC Test Ventures Ltd"));
    await page.reload({ waitUntil: "networkidle" });
    await clickNav(page, "Organization");
    body = await page.locator("body").innerText();
    check("office changes are still there after reload", body.includes("RC Test Ventures Ltd") && body.includes("RCHL-BAN"));
    await page.getByLabel("Filter offices by office type").selectOption("Test Services");
    await page.waitForTimeout(300);
    body = await page.locator("body").innerText();
    check("office type filter works", body.includes("RC Test Ventures Ltd") && !body.includes("RC TentMartin"));
    await page.getByLabel("Filter offices by office type").selectOption("All");
  }

  /* ---------- 3. Employees in all 9 companies ---------- */
  const empIds: string[] = [];
  {
    check("nav: Employees opens", await clickNav(page, "Employees"));
    const d = await dbObj();
    for (const [i, g] of GROUP_COMPANIES.entries()) {
      const office = d.companies.find((c) => c.code === g.code)!;
      await page.getByRole("button", { name: "Add Employee" }).click();
      const id = `HO-${String(i + 1).padStart(3, "0")}`;
      empIds.push(id);
      await page.getByLabel("Employee ID *").fill(id);
      await page.getByLabel("Name *", { exact: true }).fill(i === 0 ? "রহিম উদ্দিন" : `Employee ${g.code}`);
      if (i === 0) check("designation is disabled until a company is chosen", await page.getByLabel("Designation", { exact: true }).isDisabled());
      await page.getByLabel("Company", { exact: true }).selectOption(office.id);
      const options = await page.getByLabel("Designation", { exact: true }).locator("option").count();
      if (i === 0) check("designation list shows only the company's designations", options === g.designations.length + 1, `options=${options}`);
      await page.getByLabel("Designation", { exact: true }).selectOption(g.designations[g.designations.length - 1]);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await settle();
    }
    const after = await dbObj();
    const added = after.employees.filter((e) => empIds.includes(e.empId));
    check("an employee was added in each of the 9 companies", added.length === 9 && GROUP_COMPANIES.every((g) => added.some((e) => after.companies.find((c) => c.id === e.companyId)?.code === g.code && e.designation === g.designations[g.designations.length - 1])));
    check("employees have no department", added.every((e) => !e.departmentId));
    check("Bangla employee name saved exactly", added.some((e) => e.name === "রহিম উদ্দিন"));

    // Company change clears a designation that the new company does not have.
    const row = page.locator("tr").filter({ hasText: "HO-002" });
    await row.getByRole("button", { name: "Edit" }).click();
    await page.getByLabel("Name *", { exact: true }).fill("Employee RCHL edited");
    const tm = after.companies.find((c) => c.code === "RCTM")!;
    await page.getByLabel("Company", { exact: true }).selectOption(tm.id);
    check("changing company clears an invalid designation", (await page.getByLabel("Designation", { exact: true }).inputValue()) === "");
    await page.getByLabel("Designation", { exact: true }).selectOption("Chef");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await settle();
    let d2 = await dbObj();
    const e2 = d2.employees.find((e) => e.empId === "HO-002")!;
    check("employee edit and company change saved", e2.name === "Employee RCHL edited" && e2.companyId === tm.id && e2.designation === "Chef");

    // Server refuses a designation from another company.
    const bad = { ...d2, employees: d2.employees.map((e) => (e.empId === "HO-003" ? { ...e, designation: "Chef" } : e)) };
    const res = await putDb(bad, d2.version);
    check("server rejects a designation that is not at the company", res.status === 400 && /designation/i.test(res.body.error ?? ""), `status=${res.status}`);

    // Search and company filter.
    await page.getByLabel("Search employees").fill("রহিম");
    await page.waitForTimeout(300);
    check("employee search finds a Bangla name", (await page.locator("tbody").first().locator("tr").count()) === 1);
    await page.getByLabel("Search employees").fill("");
    await page.getByLabel("Filter employees by company").selectOption(tm.id);
    await page.waitForTimeout(300);
    check("company filter shows only that company", (await page.locator("tbody").first().innerText()).includes("HO-002") && !(await page.locator("tbody").first().innerText()).includes("HO-001"));
    await page.getByLabel("Filter employees by company").selectOption("All");

    // Transfer to another company with a new designation.
    await page.locator("tr").filter({ hasText: "HO-004" }).getByRole("button", { name: "Open" }).click();
    await page.waitForTimeout(500);
    await clickTab(page, "Transfer & clearance");
    const afc = d2.companies.find((c) => c.code === "RESDA")!;
    await page.getByLabel("New company").selectOption(afc.id);
    await page.getByLabel("New designation").selectOption("IT Trainer");
    await page.getByRole("button", { name: "Record Transfer" }).click();
    await settle();
    d2 = await dbObj();
    const t = d2.employees.find((e) => e.empId === "HO-004")!;
    check("transfer moves the employee and sets the new designation", t.companyId === afc.id && t.designation === "IT Trainer" && t.transfers.length === 1);
    await page.goBack().catch(() => {});
  }

  /* ---------- 4. Asset codes ---------- */
  {
    check("nav: Asset Register opens", await clickNav(page, "Asset Register"));
    const d = await dbObj();
    const office = d.companies.find((c) => c.code === "RCTI")!;
    await page.getByRole("button", { name: "Register Asset" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("Asset Name *").fill(BANGLA);
    await dialog.getByLabel("Office *").selectOption(office.id);
    await dialog.getByLabel("Quantity").fill("3");
    await page.waitForTimeout(200);
    check("one Asset Code box per item", (await dialog.locator("input[id^='asset-code-']").count()) === 3);
    await dialog.locator("#asset-code-0").fill("LAP-0001");
    const suggested = [await dialog.locator("#asset-code-1").inputValue(), await dialog.locator("#asset-code-2").inputValue()];
    check("next asset codes are suggested", suggested.join() === "LAP-0002,LAP-0003", suggested.join());
    await dialog.locator("#asset-code-2").fill("LAP-0002");
    check("duplicate code in the form is flagged at once", (await dialog.getByRole("alert").first().innerText()).includes("entered twice"));
    await dialog.getByRole("button", { name: /Register 3 assets/ }).click();
    await page.waitForTimeout(700);
    check("form with a duplicate code is not saved", (await dbObj()).assets.length === d.assets.length);
    await dialog.locator("#asset-code-2").fill("LAP-0003");
    await dialog.getByRole("button", { name: /Register 3 assets/ }).click();
    await settle();
    let a = await dbObj();
    const laps = a.assets.filter((x) => x.serial.startsWith("LAP-"));
    check("3 assets saved, each with its own code and asset ID", laps.length === 3 && new Set(laps.map((x) => x.tag)).size === 3 && laps.every((x) => x.name === BANGLA));

    await page.getByRole("button", { name: "Register Asset" }).click();
    await dialog.getByLabel("Asset Name *").fill("Office Chair");
    await dialog.getByLabel("Office *").selectOption(office.id);
    await dialog.locator("#asset-code-0").fill("lap-0002");
    check("code already in the register is flagged at once", (await dialog.getByRole("alert").first().innerText()).includes("already used"));
    await dialog.getByRole("button", { name: "Register", exact: true }).click();
    await page.waitForTimeout(700);
    check("an asset with a used code is not saved", (await dbObj()).assets.length === a.assets.length);
    await dialog.locator("#asset-code-0").fill("");
    await dialog.getByRole("button", { name: "Register", exact: true }).click();
    await page.waitForTimeout(500);
    check("an empty asset code is not saved", (await dbObj()).assets.length === a.assets.length);
    await dialog.locator("#asset-code-0").fill("CH-01");
    await dialog.getByRole("button", { name: "Register", exact: true }).click();
    await settle();
    a = await dbObj();
    const chair = a.assets.find((x) => x.serial === "CH-01");
    check("a single asset is saved with its code", Boolean(chair));
    const noCode = { ...a, assets: [{ ...chair!, id: "as-nocode", tag: "RC-FA-9999", serial: "" }, ...a.assets] };
    const res = await putDb(noCode, a.version);
    check("server rejects a new asset without a code", res.status === 400, `status=${res.status}`);
    // Searching by asset code opens the matching units.
    await page.getByLabel("Search assets").fill("LAP-0003");
    await page.waitForTimeout(400);
    const found = await page.locator("tr.rc-asset-row").filter({ hasText: "LAP-0003" }).count();
    check("asset search by code shows the unit with its Asset Code", found > 0 && !(await page.locator("body").innerText()).includes("LAP-0001"));
    await page.getByLabel("Search assets").fill("");

    // Delete a never-used unit with a reason.
    await page.locator("tr.rc-asset-row button[aria-expanded]").filter({ hasText: "Office Chair" }).first().click();
    await page.locator("tr.rc-asset-row").filter({ hasText: "CH-01" }).last().getByRole("button", { name: "Open", exact: true }).click();
    await page.waitForTimeout(500);
    const drawer = page.getByRole("dialog").last();
    const delBtn = drawer.getByRole("button", { name: /^Delete/ });
    if (await delBtn.count()) {
      await delBtn.first().click();
      await drawer.getByLabel(/Reason|Note/).first().fill("Registered by mistake");
      page.once("dialog", (dlg) => void dlg.accept());
      await drawer.getByRole("button", { name: /^Delete/ }).last().click();
      await settle();
    }
    a = await dbObj();
    check("an unused asset can be deleted with a reason", !a.assets.some((x) => x.serial === "CH-01" && !x.removedAt));
    await page.keyboard.press("Escape").catch(() => {});
  }

  /* ---------- 5. Exports (Excel + PDF), including Bangla ---------- */
  {
    await page.goto(BASE, { waitUntil: "networkidle" });
    await clickNav(page, "Asset Register");
    const reg = await exportBoth("Asset register", page.getByRole("button", { name: "Export" }).first(), "assets-");
    const d = await dbObj();
    const live = d.assets.filter((x) => !x.removedAt);
    check("Asset register Excel rows match the register", reg.rows.length - 1 === live.length, `excel=${reg.rows.length - 1} register=${live.length}`);
    check("Asset register Excel starts with Asset Code", reg.rows[0][0] === "Asset Code");
    check("Bangla text is exact in Excel", reg.rows.some((r) => r.includes(BANGLA)));
    check("Bangla text is exact in the PDF page", reg.html.includes(BANGLA));
    const pdf = await savePdf("asset-register", reg.html);
    check("PDF file is created", fs.statSync(pdf).size > 1000, pdf);

    await page.getByRole("tab", { name: "Reports" }).click();
    await page.waitForTimeout(400);
    await exportBoth("Asset report", page.getByRole("button", { name: "Export" }).last(), "asset-register-");

    await clickNav(page, "Organization");
    const off = await exportBoth("Offices", page.getByRole("button", { name: "Export" }).first(), "organization-offices-");
    check("Offices Excel rows match the offices", off.rows.length - 1 === d.companies.length, `excel=${off.rows.length - 1} offices=${d.companies.length}`);

    await clickNav(page, "Inventory");
    await clickTab(page, "Products");
    const prod = await exportBoth("Products", page.getByRole("button", { name: "Export" }).first(), "products-");
    check("Products Excel rows match the products", prod.rows.length - 1 === d.products.filter((p) => !p.removedAt).length);
    await clickTab(page, "Stock History");
    await exportBoth("Stock history", page.getByRole("button", { name: "Export" }).first(), "stock-history-");
    await clickTab(page, "Clients");
    await exportBoth("Clients", page.getByRole("button", { name: "Export" }).first(), "clients-");
    await clickTab(page, "Reports");
    await exportBoth("Stock movement", page.getByRole("button", { name: "Export" }).first(), "movement-");
    await clickNav(page, "Audit Log");
    const audit = await exportBoth("Audit log", page.getByRole("button", { name: "Export" }).first(), "audit-log-");
    check("Audit log export contains office and asset actions", audit.rows.some((r) => r.includes("Create office")) && audit.rows.some((r) => r.some((c) => /Register/.test(c))));
    // Formula-looking text stays plain text in Excel.
    check("Excel never contains formulas", fs.readdirSync(OUT).filter((f) => f.endsWith(".xlsx")).every((f) => {
      const zip = unzipSync(new Uint8Array(fs.readFileSync(path.join(OUT, f))));
      return Object.entries(zip).every(([k, v]) => !k.startsWith("xl/worksheets/") || !strFromU8(v).includes("<f>"));
    }));
  }

  /* ---------- 6. Inventory numbers ---------- */
  {
    const d = await dbObj();
    const user = d.users.find((u) => u.role === "Super Admin")!;
    const p = d.products.find((x) => x.status === "Active" && x.itemType === "Consumable")!;
    const vendor = d.vendors[0];
    const start = stockMap(d.ledger)[p.id] ?? 0;
    let r = createReceipt(d, user, { vendorId: vendor.id, date: new Date().toISOString().slice(0, 10), invoiceNo: "INV-HO-1", challanNo: "CH-HO-1", receivedBy: "E2E", destination: "Main Store", notes: "", challanImage: "", lines: [{ productId: p.id, qty: 20, unitPrice: 10 }] });
    check("receiving works", !r.error, r.error ?? "");
    const receipt = r.db.receipts.find((x) => x.challanNo === "CH-HO-1")!;
    r = createAdjustment(r.db, user, { productId: p.id, kind: "Decrease", qty: 4, reason: "Count correction", date: new Date().toISOString().slice(0, 10) });
    check("adjustment works", !r.error, r.error ?? "");
    r = createVendorReturn(r.db, user, { vendorId: vendor.id, receiptId: receipt.id, date: new Date().toISOString().slice(0, 10), reason: "Damaged", receivedBy: "E2E", notes: "", lines: [{ productId: p.id, qty: 2, condition: "Damaged" }] });
    check("vendor return works", !r.error, r.error ?? "");
    const saved = await putDb(r.db, d.version);
    check("inventory changes saved", saved.status === 200, `status=${saved.status} ${saved.body.error ?? ""}`);
    const after = await dbObj();
    const now = stockMap(after.ledger)[p.id];
    check("stock number is correct after receive +20, adjust −4, vendor return −2", now === start + 20 - 4 - 2, `start=${start} now=${now}`);
    await page.reload({ waitUntil: "networkidle" });
    await clickNav(page, "Inventory");
    await clickTab(page, "Stock History");
    const hist = await page.locator("body").innerText();
    check("stock history shows the new balance", hist.includes(String(now)) && hist.includes("CH-HO-1"));
  }

  /* ---------- 7. Uploads ---------- */
  {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200)]);
    const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(200)]);
    const up = (name: string, mimeType: string, buffer: Buffer) => page.request.post("/api/uploads", { multipart: { file: { name, mimeType, buffer } } });
    const okImg = await up("photo.png", "image/png", png);
    check("a valid image uploads", okImg.status() === 200 || okImg.status() === 201, `status=${okImg.status()}`);
    const okPdf = await up("challan.pdf", "application/pdf", pdf);
    check("a valid PDF uploads", okPdf.status() === 200 || okPdf.status() === 201, `status=${okPdf.status()}`);
    const exe = await up("tool.exe", "application/octet-stream", Buffer.from("MZ" + "x".repeat(200)));
    check("a wrong file type is rejected", exe.status() >= 400, `status=${exe.status()}`);
    const fake = await up("photo.png", "image/png", Buffer.from("not really an image"));
    check("a file pretending to be an image is rejected", fake.status() >= 400, `status=${fake.status()}`);
    const big = await up("big.png", "image/png", Buffer.concat([png, Buffer.alloc(6 * 1024 * 1024)]));
    check("a file over 5 MB is rejected", big.status() >= 400, `status=${big.status()}`);
  }

  /* ---------- 8. Dashboard, search, audit log ---------- */
  {
    await page.goto(BASE, { waitUntil: "networkidle" });
    await clickNav(page, "Dashboard");
    await page.waitForTimeout(1800); // numbers count up
    const d = await dbObj();
    const stat = async (title: string) => page.evaluate((t) => {
      const el = [...document.querySelectorAll(".rc-stat-title")].find((x) => x.textContent?.trim() === t);
      return el?.parentElement?.parentElement?.querySelector(".rc-stat-value")?.textContent?.trim() ?? "";
    }, title);
    check("dashboard Active Employees is correct", await stat("Active Employees") === String(d.employees.filter((e) => e.status === "Active").length));
    check("dashboard Product Types is correct", await stat("Product Types") === String(d.products.filter((p) => p.status === "Active").length));
    await page.keyboard.press("Control+K");
    const search = page.getByLabel("Search products, employees and records");
    await search.fill("LAP-0002");
    await page.waitForTimeout(400);
    check("global search finds an asset by its code", (await page.getByLabel("Global search").innerText()).includes(BANGLA));
    await search.fill("HO-005");
    await page.waitForTimeout(400);
    check("global search finds an employee", (await page.getByLabel("Global search").innerText()).includes("Employee"));
    await page.keyboard.press("Escape");
    await clickNav(page, "Audit Log");
    const auditText = await page.locator("body").innerText();
    check("audit log records office, employee and asset actions", ["Create office", "Create employee", "Transfer"].every((x) => auditText.includes(x)));
  }

  /* ---------- 9. Two users at once, and a lost connection ---------- */
  {
    const second = await ctxA.newPage();
    await second.goto(BASE, { waitUntil: "networkidle" });
    for (const p of [page, second]) { await clickNav(p, "Inventory"); await clickTab(p, "Vendors"); }
    const addVendor = async (p: Page, name: string) => {
      await p.getByRole("button", { name: "Add Vendor" }).click();
      await p.getByLabel("Vendor Name *").fill(name);
      await p.getByRole("button", { name: /Save|Create Vendor/ }).first().click();
    };
    await addVendor(page, "Vendor From Tab A");
    await settle(page);
    await addVendor(second, "Vendor From Tab B");
    await settle(second);
    const t = await second.locator("body").innerText();
    check("the second, older save is stopped with a clear message", t.includes("Someone else saved first"));
    let d = await dbObj();
    check("the first save is kept, nothing is silently overwritten", d.vendors.some((v) => v.name === "Vendor From Tab A") && !d.vendors.some((v) => v.name === "Vendor From Tab B"));
    await addVendor(second, "Vendor From Tab B");
    await settle(second);
    d = await dbObj();
    check("after the latest data is loaded, repeating the action saves it", d.vendors.some((v) => v.name === "Vendor From Tab B") && d.vendors.some((v) => v.name === "Vendor From Tab A"));
    await second.close();

    await page.reload({ waitUntil: "networkidle" });
    await clickNav(page, "Inventory");
    await clickTab(page, "Vendors");
    await page.route("**/api/db", (route) => (route.request().method() === "PUT" ? route.abort("internetdisconnected") : route.continue()));
    await addVendor(page, "Vendor While Offline");
    await page.waitForTimeout(1200);
    const off = await page.locator("body").innerText();
    check("a lost connection shows 'not saved'", off.includes("Server not reachable") && off.includes("Save failed"));
    await page.unroute("**/api/db");
    d = await dbObj();
    check("nothing half-saved while offline", !d.vendors.some((v) => v.name === "Vendor While Offline"));
    await page.reload({ waitUntil: "networkidle" });
    check("after reload the screen shows the real saved data", !(await page.locator("body").innerText()).includes("Vendor While Offline"));
  }

  check("no uncaught page errors", pageErrors.length === 0, pageErrors.slice(0, 3).join(" | "));
} catch (error) {
  check("handover E2E completed without exception", false, error instanceof Error ? error.message.split("\n")[0] : String(error));
} finally {
  console.log(`\nExport files and PDF screenshots: ${OUT}`);
  console.log(`\n===== HANDOVER RESULTS: ${results.filter((r) => r.pass).length}/${results.length} passed =====`);
  await ctxB?.close();
  await browser.close();
  process.exit(results.every((r) => r.pass) ? 0 : 1);
}
void E2E_USERNAME; void requireE2ePassword;
