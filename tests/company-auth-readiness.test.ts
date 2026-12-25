import test from "node:test";
import assert from "node:assert/strict";

/* Readiness tests for company-owned authentication. These are intentionally
 * small, deterministic checks of the contract used by setup, login and account
 * management. They must fail before the supporting implementation exists. */

const identityModule = () => import("../lib/account-identity.ts");

test("owner identity requires company, name, username and email", async () => {
  const m = await identityModule();
  const bad = m.normalizeAccountIdentity({
    companyName: "Real Capital",
    fullName: "Owner",
    username: "owner",
    email: "not-an-email",
  });
  assert.equal(bad.ok, false);
  const good = m.normalizeAccountIdentity({
    companyName: "  Real Capital  ",
    fullName: "  Owner Name  ",
    username: "  Owner.01  ",
    email: "  Owner@Example.COM  ",
  });
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.equal(good.value.companyName, "Real Capital");
    assert.equal(good.value.fullName, "Owner Name");
    assert.equal(good.value.username, "Owner.01");
    assert.equal(good.value.email, "Owner@Example.COM");
    assert.equal(good.value.usernameKey, "owner.01");
    assert.equal(good.value.emailKey, "owner@example.com");
  }
});

test("login resolves a case-insensitive username or email, never an internal id", async () => {
  const m = await identityModule();
  const user = { id: "u-server-1", username: "Owner.01", email: "Owner@Example.COM" };
  assert.equal(m.accountMatchesIdentifier(user, "owner.01"), true);
  assert.equal(m.accountMatchesIdentifier(user, "OWNER@EXAMPLE.COM"), true);
  assert.equal(m.accountMatchesIdentifier(user, "u-server-1"), false);
  assert.equal(m.loginKey("  Owner.01 "), "owner.01");
});

test("identity uniqueness rejects collisions with other users' identifiers", async () => {
  const m = await identityModule();
  const users = [
    { id: "a", username: "admin", email: "admin@example.com" },
    { id: "b", username: "manager", email: "manager@example.com" },
  ];
  const collision = m.assertUniqueIdentity(users, { username: "ADMIN", email: "new@example.com" }, "");
  assert.equal(collision.ok, false);
  const unique = m.assertUniqueIdentity(users, { username: "owner", email: "owner@example.com" }, "");
  assert.equal(unique.ok, true);
});

test("persisted state always retains an active Super Admin and unique identities", async () => {
  const { validateState } = await import("../lib/validate-state.ts");
  const { normalizeDb, seedDb } = await import("../lib/inventory-ops.ts");
  const base = normalizeDb(seedDb())!;
  assert.equal(validateState(base).ok, true);

  const noAdmin = normalizeDb(seedDb())!;
  noAdmin.users = noAdmin.users.map((u) => ({ ...u, role: "Receptionist" as const }));
  assert.equal(validateState(noAdmin).ok, false);

  const duplicateLogin = normalizeDb(seedDb())!;
  duplicateLogin.users[0] = { ...duplicateLogin.users[0], username: "owner", email: "owner@example.com" };
  duplicateLogin.users[1] = { ...duplicateLogin.users[1], username: "OWNER", email: "other@example.com" };
  assert.equal(validateState(duplicateLogin).ok, false);
});

test("first-run setup ignores client state and builds an empty server-owned workspace", async () => {
  const { prepareCompanySetup } = await import("../lib/setup.ts");
  const { seedDb } = await import("../lib/inventory-ops.ts");
  const rejected = prepareCompanySetup({ password: "password-1", state: seedDb() });
  assert.equal(rejected.ok, false);

  const prepared = prepareCompanySetup({
    companyName: "Real Capital",
    fullName: "Owner Name",
    username: "owner",
    email: "owner@example.com",
    password: "password-1",
    state: seedDb(),
  });
  assert.equal(prepared.ok, true);
  if (!prepared.ok) return;
  const state = JSON.parse(prepared.value.str);
  assert.equal(state.users.length, 1);
  assert.notEqual(state.users[0].id, "u-1");
  assert.equal(state.users[0].name, "Owner Name");
  assert.equal(state.users[0].username, "owner");
  assert.equal(state.users[0].email, "owner@example.com");
  assert.equal(state.users[0].role, "Super Admin");
  assert.equal(state.settings.companyName, "Real Capital");
  assert.deepEqual(state.products, []);
  // The group's 9 companies are ready from the start (owner requirement); the rest stays empty.
  assert.deepEqual(state.companies.map((c: { code: string }) => c.code), ["RCPDL", "RCHL", "RCTI", "AFC", "AFAF", "RESDA", "RCGGT", "ATGTS", "RCTM"]);
  assert.deepEqual(state.vendors, []);
  assert.deepEqual(state.ledger, []);
});
