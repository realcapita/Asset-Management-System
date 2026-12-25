import { test } from "node:test";
import assert from "node:assert/strict";
import { hashPassword, verifyPassword, checkPasswordPolicy, isCredentialFormat } from "../lib/password.ts";

test("password policy: boundaries", () => {
  assert.equal(checkPasswordPolicy("1234567"), "too_short");
  assert.equal(checkPasswordPolicy("12345678"), null);
  assert.equal(checkPasswordPolicy("x".repeat(128)), null);
  assert.equal(checkPasswordPolicy("x".repeat(129)), "too_long");
  assert.equal(checkPasswordPolicy(123), "not_string");
  assert.equal(checkPasswordPolicy(null), "not_string");
  assert.equal(checkPasswordPolicy(undefined), "not_string");
});

test("hash and verify: valid password succeeds", () => {
  const h = hashPassword("correct horse battery staple");
  assert.ok(isCredentialFormat(h), "real hash must satisfy HASH_RE");
  assert.equal(h.length, 161);
  assert.equal(verifyPassword("correct horse battery staple", h), true);
});

test("hash and verify: wrong password fails", () => {
  const h = hashPassword("correct horse battery staple");
  assert.equal(verifyPassword("wrong password", h), false);
});

test("malformed stored hashes always return false (never authenticate)", () => {
  const cases = ["salt:zz", "zz:zz", "nohash", "", "salt:00", "abcdef:123", "1234567890abcdef:00".repeat(8)];
  for (const c of cases) {
    assert.equal(isCredentialFormat(c), false, `isCredentialFormat rejected: ${JSON.stringify(c)}`);
    assert.equal(verifyPassword("anything", c), false, `verifyPassword rejected: ${JSON.stringify(c)}`);
  }
});

test("non-string inputs rejected", () => {
  assert.equal(verifyPassword(123 as unknown as string, "abc"), false);
  assert.equal(verifyPassword("pwd", 123 as unknown as string), false);
  assert.equal(verifyPassword(null as unknown as string, undefined as unknown as string), false);
  assert.equal(isCredentialFormat(123), false);
  assert.equal(isCredentialFormat(null), false);
});
