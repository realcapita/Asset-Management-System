import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { hashPassword, verifyPassword } from "../lib/password.ts";
import {
  MANUAL_ADMIN_EMAIL,
  MANUAL_ADMIN_USERNAME,
  PROTECTED_MANUAL_TEST_DB,
  assertManualDatabaseUrl,
  ensureManualTestCredential,
  readCredentialField,
  resolveManualTestDatabaseName,
} from "../scripts/manual-test-auth.mjs";

type FakePool = {
  query: (sql: string, params?: unknown[]) => Promise<{ rowCount: number; rows: Array<Record<string, unknown>> }>;
};

function fakeCredentialPool(initialHash: string) {
  const credentials = new Map<string, string>([["u-1", initialHash]]);
  const pool: FakePool = {
    async query(sql: string, params: unknown[] = []) {
      const userId = String(params[0] ?? "");
      if (sql.includes("SELECT password_hash FROM credentials")) {
        const hash = credentials.get(userId);
        return { rowCount: hash ? 1 : 0, rows: hash ? [{ password_hash: hash }] : [] };
      }
      if (sql.includes("INSERT INTO credentials")) {
        credentials.set(userId, String(params[1]));
        return { rowCount: 1, rows: [] };
      }
      throw new Error(`Unexpected query in fake credential pool: ${sql.slice(0, 80)}`);
    },
  };
  return { pool, credentials };
}

function writeCredentialFile(target: string, userId: string, password: string) {
  fs.writeFileSync(target, [
    `Database: rcims_ho_e2e_scratch`,
    `  User ID: ${userId}`,
    `  Username: ${MANUAL_ADMIN_USERNAME}`,
    `  Email: ${MANUAL_ADMIN_EMAIL}`,
    `  Password: ${password}`,
    "",
  ].join("\r\n"), "utf8");
}

const admin = {
  id: "u-1",
  name: "MD / Super Admin",
  username: MANUAL_ADMIN_USERNAME,
  email: MANUAL_ADMIN_EMAIL,
  role: "Super Admin",
};

test("manual-test auth helpers refuse protected/unknown DBs and require explicit approved DB", () => {
  const prev = process.env.IMS_MANUAL_TEST_DB;
  try {
    delete process.env.IMS_MANUAL_TEST_DB;
    assert.throws(() => resolveManualTestDatabaseName({ required: true }), /IMS_MANUAL_TEST_DB/);

    process.env.IMS_MANUAL_TEST_DB = PROTECTED_MANUAL_TEST_DB;
    assert.throws(() => resolveManualTestDatabaseName({ required: true }), /protected/i);

    process.env.IMS_MANUAL_TEST_DB = "real_capital_ims_dev";
    assert.throws(() => resolveManualTestDatabaseName({ required: true }), /Refusing|protected|allowlisted/i);

    process.env.IMS_MANUAL_TEST_DB = "rcims_ho_e2e_scratch";
    assert.equal(resolveManualTestDatabaseName({ required: true }), "rcims_ho_e2e_scratch");
    assert.equal(
      assertManualDatabaseUrl("postgresql://postgres:local-only@localhost:5432/rcims_ho_e2e_scratch"),
      "postgresql://postgres:local-only@localhost:5432/rcims_ho_e2e_scratch",
    );
  } finally {
    if (prev === undefined) delete process.env.IMS_MANUAL_TEST_DB;
    else process.env.IMS_MANUAL_TEST_DB = prev;
  }
});

test("stale local credential is rotated and verified against the stored DB hash", async () => {
  process.env.IMS_MANUAL_TEST_DB = "rcims_ho_e2e_scratch";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ims-manual-auth-"));
  const credentialsFile = path.join(dir, "credentials.txt");
  try {
    writeCredentialFile(credentialsFile, admin.id, "stale-password-1");
    const { pool, credentials } = fakeCredentialPool(hashPassword("different-password-1"));

    const result = await ensureManualTestCredential(pool as never, admin, { credentialsFile });

    assert.equal(result.rotated, true);
    assert.equal(result.userId, admin.id);
    assert.equal(result.identifier, admin.username);
    const writtenPassword = readCredentialField(credentialsFile, "Password");
    assert.ok(writtenPassword.length > 0);
    assert.equal(verifyPassword(writtenPassword, credentials.get(admin.id) ?? ""), true);
    assert.equal(readCredentialField(credentialsFile, "Database"), "rcims_ho_e2e_scratch");
  } finally {
    delete process.env.IMS_MANUAL_TEST_DB;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a valid local credential is kept and not rotated", async () => {
  process.env.IMS_MANUAL_TEST_DB = "rcims_ho_e2e_scratch";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ims-manual-auth-"));
  const credentialsFile = path.join(dir, "credentials.txt");
  try {
    const password = "valid-password-1";
    writeCredentialFile(credentialsFile, admin.id, password);
    const { pool } = fakeCredentialPool(hashPassword(password));

    const result = await ensureManualTestCredential(pool as never, admin, { credentialsFile });

    assert.equal(result.rotated, false);
    assert.equal(result.userId, admin.id);
    assert.equal(result.identifier, admin.username);
    assert.equal(result.password, password);
    assert.equal(readCredentialField(credentialsFile, "Database"), "rcims_ho_e2e_scratch");
  } finally {
    delete process.env.IMS_MANUAL_TEST_DB;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("launcher verifies the credential through the real login endpoint", () => {
  const launcher = fs.readFileSync(
    path.join(process.cwd(), "scripts", "manual-test-launch.mjs"),
    "utf8",
  );
  assert.match(launcher, /ensureManualTestAdmin\(targetPool/, "launcher bootstraps the admin");
  assert.match(launcher, /ensureManualTestCredential\(targetPool/, "launcher verifies the file password");
  assert.match(
    launcher,
    /postManualLogin\(baseUrl, credential\.identifier, credential\.password, credential\.userId\)/,
    "launcher tests the actual login API with the professional identifier",
  );
  assert.doesNotMatch(launcher, /console\.log\([^)]*password/i, "launcher must not log passwords");
});
