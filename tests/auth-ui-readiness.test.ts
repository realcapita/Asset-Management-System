import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Static contract for the owner-facing authentication UI. These checks are
// intentionally source-level: they keep the login/onboarding surfaces from
// regressing to internal ids, seeded demo data or developer-only copy.

const GATE = readFileSync(fileURLToPath(new URL("../app/components/AuthGate.tsx", import.meta.url)), "utf8");
const PAGE = readFileSync(fileURLToPath(new URL("../app/page.tsx", import.meta.url)), "utf8");
const LAYOUT = readFileSync(fileURLToPath(new URL("../app/layout.tsx", import.meta.url)), "utf8");

test("first-run setup collects owner-owned identity, not seeded state", () => {
  for (const field of ["companyName", "fullName", "username", "email", "password", "confirm"]) {
    assert.match(GATE, new RegExp(field), `setup/login UI must include ${field}`);
  }
  assert.match(GATE, /\/api\/auth\/setup/, "setup must post to the setup endpoint");
  assert.match(GATE, /companyName:|companyName,|companyName\b/, "setup payload must carry the company name");
  assert.ok(!/seedDb/.test(GATE), "the UI must never seed its own business data");
  assert.ok(!/state:\s*seedDb/.test(GATE), "client state must never be sent as setup data");
  assert.ok(!/\bstate\s*:/.test(GATE.slice(GATE.indexOf("submitSetup"), GATE.indexOf("submitLogin"))),
    "first-run setup must not send a state field");
});

test("login is identifier-based and never enumerates internal ids", () => {
  assert.match(GATE, /\/api\/auth\/login/, "login must call the login endpoint");
  assert.match(GATE, /identifier\s*:/, "login must submit a professional identifier");
  assert.ok(!/\/api\/auth\/users/.test(GATE), "account enumeration must be removed");
  assert.ok(!/<select[^>]*>[\s\S]{0,300}u\.role/.test(GATE), "login must not offer an account picker");
  assert.ok(!/userId\s*:/.test(GATE), "internal ids must not be login identifiers");
});

test("forced password change is a first-class challenge", () => {
  assert.match(GATE, /passwordChangeRequired/, "the session flag must be honoured");
  assert.match(GATE, /\/api\/auth\/password-change/, "the challenge must post to the password-change endpoint");
  for (const field of ["currentPassword", "newPassword"]) {
    assert.match(GATE, new RegExp(field), `password challenge must include ${field}`);
  }
  assert.ok(!/allowPasswordChange/.test(GATE), "client must never opt into the server-only exception");
});

test("passwords are revealable but default to hidden", () => {
  assert.match(GATE, /type=\{[^}]*\?\s*"text"\s*:\s*"password"/, "password fields need a show/hide toggle");
  assert.match(GATE, /aria-label="(?:Show|Hide)/, "the reveal control needs an accessible name");
  assert.match(GATE, /aria-pressed/, "the reveal control needs a pressed state");
});

test("all forms use real labels and announce generic server errors", () => {
  assert.match(GATE, /<label htmlFor=\{id\}/, "the shared field component must label its input");
  for (const id of ["setup-companyName", "setup-fullName", "setup-username", "setup-email", "login-identifier", "change-current", "change-password"]) {
    assert.match(GATE, new RegExp(`id="${id}"`), `${id} must be a named, labelable input`);
  }
  assert.match(GATE, /role="alert"/, "errors must be announced");
  assert.match(GATE, /r\.data\.error \?\?/, "server errors are surfaced without client-side guessing");
});

test("the application has owner-specific document metadata", () => {
  assert.match(LAYOUT, /title:\s*"Real Capital IMS"/, "the browser title must identify the product");
  assert.match(LAYOUT, /description:\s*"[^"]*inventory/i, "the description must describe inventory operations");
  assert.ok(!/Create Next App|create next app/i.test(LAYOUT), "framework starter metadata must be removed");
});

test("developer and demo copy is removed from authentication and account management", () => {
  const banned = /demo|developer|sample data|seed|npm run dev|give it to the employee|demo users/i;
  assert.ok(!banned.test(GATE), "AuthGate must not contain developer or demo copy");
  assert.ok(!/give it to the employee|demo users|Demo PIN/i.test(PAGE), "account management must not reference demo accounts");
  assert.match(PAGE, /username/i, "account management must manage login identities");
  assert.match(PAGE, /email/i, "account management must manage email identities");
  assert.match(PAGE, /last active Super Admin|cannot deactivate the last/i, "last-active admin protection must be explained in the UI");
});
