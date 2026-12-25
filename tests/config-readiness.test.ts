import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const read = (file: string) => fs.readFileSync(file, "utf8");

test("HSTS is emitted only for production runtime", () => {
  const config = read("next.config.ts");
  assert.match(config, /process\.env\.NODE_ENV === "production"/);
  assert.match(config, /\.\.\.hstsHeader/);
  assert.doesNotMatch(config, /headers: \[[\s\S]*?Strict-Transport-Security/);
});

test("environment template points at the real env file and does not pin production", () => {
  const env = read(".env.example");
  assert.match(env, /Copy to \.env for local development/);
  assert.doesNotMatch(env, /Copy to \.env\.local/);
  assert.doesNotMatch(env, /^NODE_ENV=production$/m);
  assert.match(env, /# IMS_MANUAL_TEST_DB=/);
});

test("gitignore is UTF-8 and ignores temporary audit artifacts", () => {
  const bytes = fs.readFileSync(".gitignore");
  assert.equal(bytes.includes(0), false, "gitignore must not contain UTF-16 NUL residue");
  const text = bytes.toString("utf8");
  assert.match(text, /(?:^|\n)graphify\/\r?\n/);
  assert.match(text, /(?:^|\n)\.tmp-\*/);
  assert.match(text, /(?:^|\n)\.tmp-\*\/$/m);
});

test("E2E scripts require an explicit password instead of a hardcoded fallback", () => {
  const scriptsDir = "scripts";
  const files = fs.readdirSync(scriptsDir)
    .filter((name) => name.endsWith(".ts") || name.endsWith(".mjs"))
    .map((name) => path.join(scriptsDir, name));
  for (const file of files) {
    const source = read(file);
    assert.doesNotMatch(source, /E2eSuperAdminPass1/, `${file} contains a hardcoded E2E password`);
    assert.doesNotMatch(source, /E2E_SUPER_ADMIN_PASSWORD\s*(?:\?\?|\|\|)/, `${file} has an E2E password fallback`);
  }
  assert.match(read("scripts/e2e-helpers.ts"), /Refusing E2E script: set E2E_SUPER_ADMIN_PASSWORD explicitly/);
  assert.match(read("scripts/run-browser-e2e.mjs"), /Refusing E2E launcher: set E2E_SUPER_ADMIN_PASSWORD explicitly/);
});

test("files with previously reported blank-line EOF warnings end cleanly", () => {
  for (const file of [
    "scripts/app-e2e-clearance.ts",
    "scripts/app-e2e-inventory.ts",
    "scripts/app-e2e-returns.ts",
    "scripts/verify-dev-schema.ts",
    "tests/file-storage.test.ts",
  ]) {
    const bytes = fs.readFileSync(file);
    assert.doesNotMatch(bytes.toString("utf8"), /\r?\n\r?\n$/, `${file} has a blank line at EOF`);
  }
});
