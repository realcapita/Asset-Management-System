import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { Pool } from "pg";
import { loadEnvFile } from "../lib/load-env.ts";
import { assertDisposableDatabaseName } from "../lib/pg-env.ts";
import { acquirePgTestRunLock, approvedPgAdminUrl, approvedPgTestUrl } from "../tests/pg-test-target.ts";

/**
 * Deterministic, fail-closed test entry point used by `npm test`.
 *
 * - Recreates only explicitly allowlisted disposable PostgreSQL databases.
 * - Verifies the physical cluster identity before any destructive operation.
 * - Holds a cluster-wide advisory lock across reset and test execution so two
 *   runners cannot clobber each other's scratch databases.
 * - Pins the default PG target to an allowlisted integration scratch DB.
 * - Runs test files serially so suites cannot race over shared scratch state.
 * - Never prints connection strings, passwords or other secrets.
 */
loadEnvFile();

const scratchDatabases = [
  "rcims_ho_integration_test",
  "rcims_ho_e2e_scratch",
  "rcims_ho_e2e_verify",
  "rcims_ho_setup_test",
  "rcims_ho_readiness_test",
];

for (const name of scratchDatabases) assertDisposableDatabaseName(name);

// Fail closed before any destructive operation: the shared helper validates
// the approved local cluster, pins its identity, and holds one cluster-scoped
// run lock across both the scratch reset and all child test processes.
const runLock = await acquirePgTestRunLock();

let result;
try {
  const admin = new Pool({ connectionString: approvedPgAdminUrl() });
  try {
    for (const name of scratchDatabases) {
      await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await admin.query(`CREATE DATABASE ${name}`);
    }
  } finally {
    await admin.end();
  }

  // Tests must never write into a real uploads folder (data/uploads or the
  // .env IMS_UPLOAD_DIR). Every run gets its own empty temporary folder.
  const testUploads = fs.mkdtempSync(path.join(os.tmpdir(), "real-capita-ims-test-uploads-"));

  const testDir = path.join(process.cwd(), "tests");
  const testFiles = fs
    .readdirSync(testDir)
    .filter((name) => name.endsWith(".test.ts"))
    .sort()
    .map((name) => path.join(testDir, name));

  result = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "--test", "--test-concurrency=1", ...testFiles],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        DATABASE_URL: approvedPgTestUrl("rcims_ho_integration_test"),
        USE_POSTGRES: "true",
        PG_INTEGRATION_TEST: "1",
        PG_INTEGRATION_APPROVED: "1",
        IMS_UPLOAD_DIR: testUploads,
      },
      stdio: "inherit",
    },
  );
} finally {
  await runLock.release();
}

process.exit(result?.status ?? 1);
