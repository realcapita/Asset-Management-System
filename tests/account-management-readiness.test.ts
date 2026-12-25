import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROUTE = readFileSync(fileURLToPath(new URL("../app/api/auth/[action]/route.ts", import.meta.url)), "utf8");
const AUTH = readFileSync(fileURLToPath(new URL("../lib/auth.ts", import.meta.url)), "utf8");

const read = (name: string) => import(`../lib/${name}.ts`);

test("managed accounts require a professional identity and a policy-compliant temporary password", async () => {
  const m = await read("account-management");
  const bad = m.validateManagedAccountInput({
    name: "Owner", role: "Manager", username: "ab", email: "nope", password: "short",
  });
  assert.equal(bad.ok, false);

  const good = m.validateManagedAccountInput({
    name: "  Ada Lovelace  ",
    role: "Manager",
    username: "  ada.ops  ",
    email: "  Ada@Example.COM  ",
    password: "temporary-pass-123",
  });
  assert.equal(good.ok, true);
  if (good.ok) {
    assert.equal(good.value.identity.fullName, "Ada Lovelace");
    assert.equal(good.value.identity.username, "ada.ops");
    assert.equal(good.value.identity.emailKey, "ada@example.com");
    assert.equal(good.value.role, "Manager");
  }
});

test("admins cannot manage equal or higher roles", async () => {
  const m = await read("account-management");
  assert.equal(m.canManageRole("Sub Admin", "Manager").ok, true);
  assert.equal(m.canManageRole("Manager", "Manager").ok, false);
  assert.equal(m.canManageRole("Manager", "Sub Admin").ok, false);
  assert.equal(m.canManageRole("Super Admin", "Sub Admin").ok, true);
});

test("the last active Super Admin cannot be deactivated or demoted", async () => {
  const m = await read("account-management");
  const users = [
    { id: "u-1", name: "Owner", role: "Super Admin", active: true },
    { id: "u-2", name: "Manager", role: "Manager", active: true },
  ];
  assert.equal(m.assertLastActiveSuperAdmin(users, "u-1", { active: false }).ok, false);
  assert.equal(m.assertLastActiveSuperAdmin(users, "u-1", { role: "Manager" }).ok, false);
  assert.equal(m.assertLastActiveSuperAdmin(users, "u-1", { backupAccess: false }).ok, true);
  assert.equal(m.assertLastActiveSuperAdmin(users, "u-2", { active: false }).ok, true);
});

test("identity uniqueness includes the edited user's own record and excludes it from conflicts", async () => {
  const m = await read("account-management");
  const users = [
    { id: "u-1", username: "owner", email: "owner@example.com" },
    { id: "u-2", username: "manager", email: "manager@example.com" },
  ];
  assert.equal(m.assertManagedIdentityUnique(users, { username: "OWNER", email: "other@example.com" }, "u-1").ok, true);
  assert.equal(m.assertManagedIdentityUnique(users, { username: "OWNER", email: "other@example.com" }, "u-2").ok, false);
  assert.equal(m.assertManagedIdentityUnique(users, { username: "new.user", email: "MANAGER@example.com" }, "u-1").ok, false);
});

test("account create and update actions are authenticated, same-origin and audited", () => {
  for (const action of ['action === "accounts"', 'action === "account-update"']) {
    assert.ok(ROUTE.includes(action), `route must handle ${action}`);
  }
  assert.ok(/requestOriginIsTrusted\(req\)/.test(ROUTE), "account writes must pass an Origin gate");
  assert.ok(/sessionUser\(\)/.test(ROUTE), "account writes require a real session");
  assert.ok(/temporary:\s*true/.test(ROUTE) || /setPassword\(/.test(ROUTE), "created accounts get a temporary password");
  assert.ok(/canManageRole/.test(ROUTE), "role hierarchy is enforced server-side");
  assert.ok(/assertLastActiveSuperAdmin/.test(ROUTE), "last active Super Admin is enforced server-side");
  assert.ok(/revokeUserSessions/.test(ROUTE), "deactivation and demotion revoke sessions");
  assert.ok(/audit/.test(ROUTE), "account changes are written to the server-owned audit log");
});

test("all credential-bearing POST actions have an Origin gate", () => {
  for (const action of ["login", "password-change", "password", "setup", "logout"]) {
    const start = ROUTE.indexOf(`if (action === "${action}")`);
    assert.ok(start >= 0, `route must handle ${action}`);
    const end = ROUTE.indexOf("\n  if (action === ", start + 1);
    const block = end < 0 ? ROUTE.slice(start) : ROUTE.slice(start, end);
    assert.match(block, /requestOriginIsTrusted\(req\)/, `${action} must reject cross-origin requests`);
  }
});

test("password resets revoke sessions and remain forced-change", () => {
  assert.ok(/setPassword\(/.test(AUTH), "password writes go through the shared credential helper");
  const pgAuth = readFileSync(new URL("../lib/db-pg.ts", import.meta.url), "utf8");
  assert.ok(/DELETE FROM sessions WHERE user_id/.test(pgAuth), "credential writes revoke existing sessions");
  assert.match(ROUTE, /temporary:\s*true/, "admin password reset is temporary by default");
  assert.match(ROUTE, /passwordChangeRequired/.test(ROUTE) ? /passwordChangeRequired/ : /readCredentialState/, "forced-change state is returned");
});
