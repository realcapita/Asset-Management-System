import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  APPROVED_DISPOSABLE_DB_NAMES,
  PROTECTED_DB_NAMES,
  assertApprovedDisposableDatabaseName,
  assertApprovedPgTestHost,
  assertApprovedPgTestHostParts,
  assertSafeDisposableSqlitePath,
  assertSafeDisposableUploadDir,
  assertSafePgTestDatabaseUrl,
  isWithinProtectedUploads,
  protectedSqlitePath,
  protectedUploadsDir,
} from "./test-target-guard.ts";
import {
  APPROVED_DISPOSABLE_DB_NAMES as LIB_APPROVED_DISPOSABLE_DB_NAMES,
  PROTECTED_DATABASE_NAMES,
  assertDisposableDatabaseName,
} from "../lib/pg-env.ts";
import { configurePgTestTarget } from "./pg-test-target.ts";

test("protected database names are rejected", () => {
  const protectedNames = [
    "real_capital_ims_dev",
    "real_capital_ims_test",
    "real_capital_ims_handover",
    "real_capital_ims_owner",
    "real_capital_ims_demo",
    "real_capital_ims_manual_test",
    "real_capital_ims_recovery_b",
  ];
  for (const name of protectedNames) {
    assert.throws(() => assertApprovedDisposableDatabaseName(name), /protected/i);
    assert.throws(() => assertDisposableDatabaseName(name), /protected/i);
  }
});

test("unknown persistent database names are rejected by default", () => {
  for (const name of ["real_capital_ims", "mydb", "real_capital_ims_prodcopy", "customer_data"]) {
    assert.throws(() => assertApprovedDisposableDatabaseName(name), /unknown|non-allowlisted|Refusing/);
  }
});

test("production-like database names are rejected", () => {
  for (const name of ["real_capital_ims_prod", "production_db", "live_scratch", "main_scratch", "primary_scratch"]) {
    assert.throws(() => assertApprovedDisposableDatabaseName(name), /unsafe|protected|unknown|Refusing/);
  }
});

test("explicitly approved disposable scratch databases are accepted", () => {
  for (const name of [
    "rcims_ho_setup_test",
    "rcims_ho_e2e_scratch",
    "rcims_ho_e2e_verify",
    "rcims_ho_integration_test",
    "rcims_ho_readiness_test",
    "rcims_ho_recovery_scratch",
  ]) {
    assert.doesNotThrow(() => assertApprovedDisposableDatabaseName(name));
    assert.doesNotThrow(() => assertDisposableDatabaseName(name));
  }
});

test("wildcard-looking scratch names are rejected unless explicitly allowlisted", () => {
  for (const name of [
    "real_capital_ims_att_a",
    "real_capital_ims_recovery_b",
    "real_capital_ims_manual_test",
    "real_capital_ims_pg_integration_123",
    "real_capital_ims_random_scratch",
  ]) {
    assert.throws(() => assertApprovedDisposableDatabaseName(name), /unknown|non-allowlisted|Refusing/);
  }
});

test("configurePgTestTarget rejects protected and unknown targets before changing env", () => {
  const snapshot = { ...process.env };
  try {
    process.env.DATABASE_URL = "postgresql://u:p@localhost:5432/rcims_ho_e2e_scratch";
    assert.throws(() => configurePgTestTarget("real_capital_ims_dev"), /Refusing/);
    assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/rcims_ho_e2e_scratch");
    assert.throws(() => configurePgTestTarget("customer_data"), /Refusing/);
    assert.equal(new URL(process.env.DATABASE_URL!).pathname, "/rcims_ho_e2e_scratch");
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in snapshot)) delete process.env[key];
    }
    Object.assign(process.env, snapshot);
  }
});

test("configurePgTestTarget pins the connection to an approved scratch database", () => {
  const snapshot = { ...process.env };
  try {
    process.env.PGDATABASE = "real_capital_ims_dev";
    configurePgTestTarget("rcims_ho_setup_test");
    const url = new URL(process.env.DATABASE_URL!);
    assert.equal(url.pathname, "/rcims_ho_setup_test");
    assert.equal(process.env.USE_POSTGRES, "true");
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in snapshot)) delete process.env[key];
    }
    Object.assign(process.env, snapshot);
  }
});

test("PG URL guard rejects protected/unknown and accepts approved disposable", () => {
  assert.throws(() => assertSafePgTestDatabaseUrl("postgresql://u:p@localhost:5432/real_capital_ims_dev"), /protected|Refusing/);
  assert.throws(() => assertSafePgTestDatabaseUrl("postgresql://u:p@localhost:5432/real_capital_ims_test"), /protected|Refusing/);
  assert.throws(() => assertSafePgTestDatabaseUrl("postgresql://u:p@localhost:5432/some_random_db"), /unknown|Refusing/);
  assert.doesNotThrow(() => assertSafePgTestDatabaseUrl("postgresql://u:p@localhost:5432/rcims_ho_e2e_scratch"));
});

test("PG test target guard rejects remote hosts and non-standard ports", () => {
  assert.doesNotThrow(() => assertApprovedPgTestHostParts("localhost", "5432"));
  assert.doesNotThrow(() => assertApprovedPgTestHostParts("127.0.0.1", undefined));
  assert.doesNotThrow(() => assertApprovedPgTestHostParts("[::1]", "5432"));
  assert.throws(() => assertApprovedPgTestHostParts("db.example.com", "5432"), /host|Refusing/);
  assert.throws(() => assertApprovedPgTestHostParts("localhost", "5433"), /port|Refusing/);
  assert.throws(
    () => assertSafePgTestDatabaseUrl("postgresql://u:p@db.example.com:5432/rcims_ho_e2e_scratch"),
    /host|Refusing/,
    "an approved database name must not authorize a remote cluster",
  );
  assert.throws(
    () => assertSafePgTestDatabaseUrl("postgresql://u:p@localhost:5432/rcims_ho_e2e_scratch?host=prod-db.internal"),
    /query|Refusing/,
    "pg query parameters must not override the approved host",
  );
  assert.throws(
    () => assertSafePgTestDatabaseUrl("postgresql://u:p@localhost:5432/rcims_ho_e2e_scratch?port=5433"),
    /query|Refusing/,
    "pg query parameters must not override the approved port",
  );
});

test("configurePgTestTarget refuses an ambient remote target before changing env", () => {
  const snapshot = { ...process.env };
  try {
    process.env.DATABASE_URL = "postgresql://u:p@db.example.com:5432/real_capital_ims_handover";
    assert.throws(() => configurePgTestTarget("rcims_ho_setup_test"), /host|Refusing/);
    assert.equal(process.env.DATABASE_URL, "postgresql://u:p@db.example.com:5432/real_capital_ims_handover");
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in snapshot)) delete process.env[key];
    }
    Object.assign(process.env, snapshot);
  }
});

test("SQLite paths outside disposable temp storage are rejected", () => {
  assert.throws(() => assertSafeDisposableSqlitePath(path.resolve("data", "pids.sqlite")), /protected|Refusing/);
  assert.throws(() => assertSafeDisposableSqlitePath(path.resolve("C:\\Windows\\Temp\\not-really-temp.sqlite")), /temp|Refusing/);
});

test("original data/pids.sqlite is rejected as write target", () => {
  assert.throws(() => assertSafeDisposableSqlitePath(protectedSqlitePath()), /protected|Refusing/);
});

test("original data/uploads directory is rejected as write target", () => {
  assert.throws(() => assertSafeDisposableUploadDir(protectedUploadsDir()), /protected|Refusing/);
  const inside = path.join(protectedUploadsDir(), "subdir");
  assert.throws(() => assertSafeDisposableUploadDir(inside), /protected|Refusing/);
  assert.equal(isWithinProtectedUploads(inside), true);
});

test("disposable temp sqlite/upload paths are accepted", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pids-guard-ok-"));
  try {
    const db = path.join(root, "data", "pids.sqlite");
    const up = path.join(root, "data", "uploads");
    fs.mkdirSync(up, { recursive: true });
    assert.doesNotThrow(() => assertSafeDisposableSqlitePath(db));
    assert.doesNotThrow(() => assertSafeDisposableUploadDir(up));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("symlink/path traversal attempts cannot bypass upload path validation", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pids-guard-symlink-"));
  try {
    const link = path.join(root, "uploads-link");
    // Pointing at protected uploads should be rejected even if created via symlink/junction.
    try {
      fs.symlinkSync(protectedUploadsDir(), link, "junction");
    } catch {
      t.skip("Symlink/junction creation not permitted in this environment");
      return;
    }
    assert.throws(() => assertSafeDisposableUploadDir(link), /protected|Symlink escape|Refusing/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("test runner acquires the shared cluster lock and verifies identity before scratch DDL", () => {
  const runner = fs.readFileSync(new URL("../scripts/test-all.mjs", import.meta.url), "utf8");
  const target = fs.readFileSync(new URL("./pg-test-target.ts", import.meta.url), "utf8");
  assert.match(runner, /acquirePgTestRunLock\(\)[\s\S]*DROP DATABASE/);
  assert.match(runner, /approvedPgTestUrl\("rcims_ho_integration_test"\)/);
  assert.match(runner, /await runLock\.release\(\)/);
  assert.match(target, /assertPgTestClusterIdentity\(\)[\s\S]*pg_advisory_lock/);
  assert.match(target, /pg_advisory_unlock/);
  assert.match(target, /pids-test-run:\$\{clusterSystemId\}/);
  assert.doesNotMatch(runner, /pids-reset:test-all/);
});

test("PG test host guard rejects non-PostgreSQL schemes", () => {
  assert.throws(
    () => assertApprovedPgTestHost("socket:/tmp/.s.PGSQL.5432"),
    /scheme|Refusing/,
    "domain socket URLs must not authorize scratch DDL",
  );
  assert.doesNotThrow(() => assertApprovedPgTestHost("postgres://u:p@localhost:5432/rcims_ho_e2e_scratch"));
});

test("setup PG E2E test has no raw scratch DDL and uses the shared guards", () => {
  const source = fs.readFileSync(new URL("./setup-pg-e2e.test.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /DROP DATABASE|CREATE DATABASE/);
  assert.match(source, /configurePgTestTarget\(SCRATCH\)/);
  assert.match(source, /assertPgTestClusterIdentity\(SCRATCH\)/);
  assert.match(source, /acquirePgTestRunLock\(\)/);
  assert.match(source, /resetDisposableDatabase\(SCRATCH\)/);
});

test("PG harness verifies cluster identity before resetting the scratch database", () => {
  const source = fs.readFileSync(new URL("./pg-harness.ts", import.meta.url), "utf8");
  const identityAt = source.indexOf("assertPgTestClusterIdentity(name)");
  const resetAt = source.indexOf("resetDisposableDatabase(name)");
  assert.ok(identityAt >= 0 && resetAt > identityAt, "identity check must precede destructive reset");
  assert.match(source, /acquirePgTestRunLock\(\)/);
  assert.match(source, /runLock\.release\(\)/);
});

test("manual auth helper rejects pg connection query overrides", async () => {
  const { assertManualDatabaseUrl } = await import("../scripts/manual-test-auth.mjs");
  const name = "rcims_ho_e2e_scratch";
  assert.doesNotThrow(() => assertManualDatabaseUrl(`postgresql://u:p@localhost:5432/${name}`, name));
  assert.throws(
    () => assertManualDatabaseUrl(`postgresql://u:p@localhost:5432/${name}?host=prod-db.internal`, name),
    /query|Refusing/,
  );
  assert.throws(
    () => assertManualDatabaseUrl(`postgresql://u:p@localhost:5433/${name}`, name),
    /port|Refusing/,
  );
});

test("test guards and production helpers share one database name policy", () => {
  assert.equal(PROTECTED_DB_NAMES, PROTECTED_DATABASE_NAMES);
  assert.equal(APPROVED_DISPOSABLE_DB_NAMES, LIB_APPROVED_DISPOSABLE_DB_NAMES);
  assert.deepEqual([...PROTECTED_DB_NAMES].sort(), [...PROTECTED_DATABASE_NAMES].sort());
  assert.deepEqual([...APPROVED_DISPOSABLE_DB_NAMES].sort(), [...LIB_APPROVED_DISPOSABLE_DB_NAMES].sort());
});

test("destructive entry points do not use ad-hoc run lock keys", () => {
  for (const rel of [
    "../scripts/test-all.mjs",
    "../scripts/run-browser-e2e.mjs",
    "./pg-harness.ts",
    "./setup-pg-e2e.test.ts",
  ]) {
    const source = fs.readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.doesNotMatch(source, /pids-reset:test-all/, `${rel} must use the shared run lock`);
  }
});

test("scratch restore helper has no hardcoded backup path or password", () => {
  const source = fs.readFileSync(new URL("../scripts/restore-to-scratch.ts", import.meta.url), "utf8");
  assert.match(source, /RESTORE_TO_SCRATCH_APPROVED/);
  assert.match(source, /assertDisposableDatabaseName/);
  assert.match(source, /IMS_RESTORE_ADMIN_PASSWORD/);
  assert.doesNotMatch(source, /backup-a\.json/);
  assert.doesNotMatch(source, /E2eSuperAdminPass1/);
});