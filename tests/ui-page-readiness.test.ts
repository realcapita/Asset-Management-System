import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Static contracts for owner-facing UI structure. These checks intentionally
// read source rather than rendering React: they keep account creation, dialog
// behavior, labels and attachment previews from regressing while the server
// contracts are implemented separately.

const PAGE = readFileSync(fileURLToPath(new URL("../app/page.tsx", import.meta.url)), "utf8");
const UPLOAD = readFileSync(fileURLToPath(new URL("../app/components/ImageUpload.tsx", import.meta.url)), "utf8");
const COMPANY = readFileSync(fileURLToPath(new URL("../app/components/CompanyManagement.tsx", import.meta.url)), "utf8");

test("account creation posts the exact managed-account contract", () => {
  const at = PAGE.indexOf('fetch("/api/auth/accounts"');
  assert.ok(at >= 0, "account creation must use POST /api/auth/accounts");
  const call = PAGE.slice(at, at + 900);
  assert.match(call, /method:\s*"POST"/);
  const body = call.match(/JSON\.stringify\(\{([\s\S]*?)\}\)/);
  assert.ok(body, "the accounts request must send a JSON body");
  for (const key of ["name", "role", "employeeId", "username", "email", "password"]) {
    assert.match(body[1], new RegExp(`\\b${key}\\s*:`), `account body must include ${key}`);
  }
  assert.ok(!/userId\s*:/.test(body[1]), "account creation must not send an internal id");
  assert.ok(!/state\s*:/.test(body[1]), "account creation must not send client state");
  assert.ok(!/passwordHash\s*:/.test(body[1]), "account creation must not send a hash");
  assert.match(call, /data\.error\s*\?\?/, "server errors must be surfaced without raw exception text");
  assert.match(PAGE, /temporary password/i, "success must explain the temporary password");
  assert.match(PAGE, /first sign-in/i, "success must require a change at first sign-in");
});

test("account lifecycle actions use the server-owned account-update endpoint", () => {
  const bodies = [...PAGE.matchAll(/fetch\("\/api\/auth\/account-update"[\s\S]{0,500}?JSON\.stringify\(\{([^}]*)\}\)/g)].map((m) => m[1]);
  assert.ok(bodies.length >= 3, "deactivate, reactivate and backup access must all post to account-update");
  assert.ok(bodies.some((body) => /userId\s*:/.test(body) && /active\s*:\s*false/.test(body)), "deactivation must send { userId, active: false }");
  assert.ok(bodies.some((body) => /userId\s*:/.test(body) && /active\s*:\s*true/.test(body)), "reactivation must send { userId, active: true }");
  assert.ok(bodies.some((body) => /userId\s*:/.test(body) && /backupAccess\s*:/.test(body)), "backup access must send { userId, backupAccess }");
  for (const body of bodies) {
    assert.ok(!/state\s*:/.test(body), "account updates must not send client state");
  }
  const usersSection = PAGE.slice(PAGE.indexOf("function UsersPage"), PAGE.indexOf("function AuditPage"));
  assert.ok(!/routeApproval/.test(usersSection), "account changes must not be faked as local approval requests");
  assert.ok(!/users:\s*\[\.\.\.d\.users/.test(usersSection), "account rows must not be mutated in client state");
  assert.match(usersSection, /data\.error\s*\?\?/, "server errors must be shown for account updates");
  assert.match(usersSection, /flush\?\.\(\)/, "pending client writes must be flushed before server-owned changes");
});

test("the add-user form collects and validates owner-owned identities", () => {
  for (const label of ["Full name", "Username", "Email", "Role", "Linked employee", "Initial password"]) {
    assert.match(PAGE, new RegExp(label, "i"), `the add-user form must collect ${label}`);
  }
  assert.match(PAGE, /\[A-Za-z0-9._-\]\{3,32\}/, "username rules must be enforced client-side");
  assert.match(PAGE, /type="email"/, "email must use an email control");
  assert.match(PAGE, /minLength=\{8\}/, "initial and reset passwords must be at least 8 characters");
  assert.match(PAGE, /htmlFor=\{[^}]*username/i, "username must have a real label");
  assert.match(PAGE, /htmlFor=\{[^}]*email/i, "email must have a real label");
  assert.match(PAGE, /aria-invalid/, "field errors must mark invalid controls");
  assert.match(PAGE, /aria-describedby/, "field errors must be described for assistive tech");
});

test("password management copy is owner-facing and explains the forced change", () => {
  assert.match(PAGE, /temporary password/i);
  assert.match(PAGE, /signed out everywhere/i);
  assert.match(PAGE, /password change at (?:their )?next sign-in/i);
  assert.match(PAGE, /fetch\("\/api\/auth\/password"/, "reset must still use the password endpoint");
  const at = PAGE.indexOf('fetch("/api/auth/password"');
  const call = PAGE.slice(at, at + 500);
  assert.match(call, /userId\s*:/);
  assert.match(call, /password\s*:/);
});

test("the last active Super Admin is visibly protected", () => {
  assert.match(PAGE, /last active Super Admin/i, "the UI must explain the protection");
  assert.match(PAGE, /cannot be deactivated or demoted/i);
  assert.match(PAGE, /lastActiveSuperAdmin/, "the table must compute the protected row");
  assert.match(PAGE, /disabled=\{[^}]*lastActiveSuperAdmin/, "deactivation must be disabled for that row");
  assert.match(PAGE, /Protected[^<]{0,60}Super Admin/i, "the action must be labelled clearly");
});

test("the users table shows identity columns and renders redacted values as an em dash", () => {
  const heads = PAGE.match(/heads=\{\["User"[\s\S]*?\]\}/);
  assert.ok(heads, "users table headers must be present");
  assert.match(heads[0], /"Username"/);
  assert.match(heads[0], /"Email"/);
  assert.match(PAGE, /identityCell\(u\.username\)/);
  assert.match(PAGE, /identityCell\(u\.email\)/);
  assert.match(PAGE, /typeof v === "string"[^\n]{0,80}"—"/, "null or redacted identities must render as an em dash");
});

test("owned UI controls have accessible names and dialogs manage focus", () => {
  assert.match(PAGE, /<label htmlFor=\{[^}]+\}/, "owned forms use associated labels");
  assert.match(PAGE, /aria-label="Search products/, "global search needs an accessible name");
  assert.match(PAGE, /aria-label=\{`Comment for /, "approval comments need an accessible name");
  assert.match(PAGE, /aria-label="Open menu"/, "icon-only menu button needs an accessible name");
  assert.match(PAGE, /aria-label="Close sidebar"/, "icon-only backdrop needs an accessible name");
  assert.match(COMPANY, /aria-label="Filter offices by office type"/);
  assert.match(COMPANY, /aria-label="Filter offices by status"/);
  assert.match(COMPANY, /aria-label=\{`Assign /);
  assert.match(UPLOAD, /htmlFor=\{inputId\}/, "file input must be associated with its label");
  assert.match(UPLOAD, /onKeyDown=/, "drop zone must be keyboard operable");

  for (const [name, source] of [["page", PAGE], ["company", COMPANY]] as const) {
    assert.match(source, /role="dialog"/, `${name} dialogs need dialog semantics`);
    assert.match(source, /e\.key === "Escape"/, `${name} dialogs must close on Escape`);
    assert.match(source, /querySelectorAll/, `${name} dialogs must trap focus`);
    assert.match(source, /\.focus\(\)/, `${name} dialogs must move and restore focus`);
  }
  const inlinePageDialog = PAGE.slice(PAGE.indexOf("function NotificationsPanel"), PAGE.indexOf("function Palette"));
  const inlineCompanyDialog = COMPANY.slice(COMPANY.indexOf("function DialogCard"), COMPANY.indexOf("function LabeledSearchBox"));
  assert.doesNotMatch(inlinePageDialog, /aria-modal/, "the anchored notifications popover must not claim modality");
  assert.doesNotMatch(inlineCompanyDialog, /aria-modal/, "inline company forms must not claim modality");
});

test("attachment previews are safe for images and non-images", () => {
  assert.match(UPLOAD, /data:image\//, "legacy image data URLs must be recognized");
  assert.match(UPLOAD, /content-type/i, "stored files must be classified by content type");
  assert.match(UPLOAD, /<img[^>]*alt=\{/, "previews need meaningful alt text");
  assert.match(UPLOAD, /onError=/, "failed image loads must not show a broken image");
  assert.match(UPLOAD, /previewKind/, "non-image files must use an icon instead of an image");
  assert.match(UPLOAD, /\.name/, "the uploaded filename must be displayed");
  assert.match(UPLOAD, /formatFileSize/, "the uploaded file size must be displayed");
  assert.match(UPLOAD, /window\.confirm\(/, "removing an attachment must confirm the consequence");
});

test("global search destinations all resolve to existing pages", () => {
  const known = new Set([
    "Dashboard", "Companies", "Employees", "Assets", "Inventory", "Approvals",
    "Users", "Audit", "Backup",
  ]);
  const destinations = [...PAGE.matchAll(/page:\s*"([^"]+)"/g)].map((m) => m[1]);
  assert.ok(destinations.length >= 5, "search should offer both pages and records");
  for (const destination of destinations) {
    assert.ok(known.has(destination), `search destination "${destination}" must be a rendered page`);
  }
});

test("achievements feature is absent from shell navigation and routing", () => {
  assert.doesNotMatch(PAGE, /name:\s*"Achievements"/, "sidebar must not expose Achievements");
  assert.doesNotMatch(PAGE, /case\s*"Achievements"/, "Achievements must not be a renderable page");
  assert.doesNotMatch(PAGE, /function Achievements\b/, "Achievements page component must be removed");
  assert.doesNotMatch(PAGE, /achievement\.manage/i, "Achievements permission must not be referenced by the shell");
});

test("backup degradation warnings are surfaced without inventing them", () => {
  assert.match(PAGE, /Array\.isArray\([^)]*warnings/, "only an API warnings array may produce a notice");
  assert.match(PAGE, /role="alert"/, "warnings must be announced");
  assert.match(PAGE, /backupWarnings/, "warnings must be stored and rendered");
  assert.match(PAGE, /setBackupWarnings\(\[\]/, "warnings must be cleared when absent");
});

test("destructive actions name their consequence", () => {
  assert.match(PAGE, /window\.confirm\("Restore this backup\?[^"]*replaced/);
  const usersSection = PAGE.slice(PAGE.indexOf("function UsersPage"), PAGE.indexOf("function AuditPage"));
  assert.match(usersSection, /window\.confirm\([^)]*Deactivate/);
  assert.match(usersSection, /signed out everywhere/, "deactivation must explain that sessions are revoked");
  assert.match(COMPANY, /window\.confirm\(/);
  assert.match(COMPANY, /cannot be undone|marked lost|cleared/i, "asset and clearance confirmations must explain the result");
});

test("owned UI files contain no developer or demo copy", () => {
  const banned = /\b(demo|developer|sample data|seed data|for testing|npm run dev)\b/i;
  for (const [name, source] of [["page", PAGE], ["upload", UPLOAD], ["company", COMPANY]] as const) {
    assert.ok(!banned.test(source), `${name} must not contain developer or demo copy`);
  }
});
