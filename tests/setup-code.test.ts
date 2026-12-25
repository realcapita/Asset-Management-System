import test from "node:test";
import assert from "node:assert/strict";

test("setup code: required in production, compared exactly, never optional once set", async () => {
  const { checkSetupCode } = await import("../lib/setup-code.ts");
  assert.equal(checkSetupCode(undefined, { NODE_ENV: "production" }), "not_configured");
  assert.equal(checkSetupCode("anything", { NODE_ENV: "production", SETUP_CODE: "short" }), "not_configured");
  assert.equal(checkSetupCode(undefined, { NODE_ENV: "development" }), "ok", "local development without a code keeps working");
  const env = { NODE_ENV: "production", SETUP_CODE: "Long-Setup-Code-42" };
  assert.equal(checkSetupCode("Long-Setup-Code-42", env), "ok");
  assert.equal(checkSetupCode("  Long-Setup-Code-42  ", env), "ok");
  assert.equal(checkSetupCode("long-setup-code-42", env), "wrong", "case matters");
  assert.equal(checkSetupCode("", env), "wrong");
  assert.equal(checkSetupCode(42, env), "wrong");
  assert.equal(checkSetupCode("x".repeat(300), env), "wrong");
  assert.equal(checkSetupCode(undefined, { NODE_ENV: "development", SETUP_CODE: "Long-Setup-Code-42" }), "wrong", "a configured code is required in every mode");
});
