import { Pool } from "pg";

import {
  adminDatabaseUrl,
  describePgDatabase,
} from "../lib/pg-env.ts";
import {
  CREDENTIALS_FILE,
  PROTECTED_MANUAL_TEST_DB,
  UPLOAD_DIR,
  assertManualDatabaseUrl,
  ensureManualTestAdmin,
  ensureManualTestCredential,
  findFreePort,
  loadManualEnv,
  manualDatabaseUrl,
  readCredentialField,
  requireManualTestDatabaseName,
  verifyManualLogin,
} from "./manual-test-auth.mjs";

async function main() {
  loadManualEnv();
  const dbName = requireManualTestDatabaseName();
  const manualUrl = manualDatabaseUrl();
  assertManualDatabaseUrl(manualUrl, dbName);

  const adminPool = new Pool({ connectionString: adminDatabaseUrl() });
  const targetPool = new Pool({ connectionString: manualUrl });
  let credential;
  let admin;
  try {
    const found = await adminPool.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
    if (found.rowCount !== 1) {
      throw new Error(
        `Manual test database '${dbName}' is missing. Nothing was changed. ` +
        `${PROTECTED_MANUAL_TEST_DB} is protected and cannot be used or created by this script.`,
      );
    }

    const preferredUserId = readCredentialField(CREDENTIALS_FILE, "User ID");
    admin = await ensureManualTestAdmin(targetPool, preferredUserId);
    // Recovery always rotates: a stale file must never keep pointing at a
    // password the owner cannot use.
    credential = await ensureManualTestCredential(targetPool, admin, { forceRotate: true });
  } finally {
    await adminPool.end();
    await targetPool.end();
  }

  // Verify the new credential through the real app, not just the stored hash.
  // A temporary port avoids disturbing an already-running 3100 launcher.
  const port = await findFreePort();
  await verifyManualLogin({
    port,
    databaseUrl: manualUrl,
    uploadDir: UPLOAD_DIR,
    userId: credential.userId,
    identifier: credential.identifier,
    password: credential.password,
  });

  console.log("MANUAL_ACCOUNT_RECOVERED");
  console.log(`database=${dbName}`);
  console.log(`user=${credential.identifier}`);
  console.log(`credentials=${CREDENTIALS_FILE}`);
  console.log(`database_connection=${describePgDatabase(manualUrl)}`);
  console.log(`login_verified_on_port=${port}`);
  console.log("A new password was written to the credential file. It was not printed.");
}

function redactDatabaseError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, (value) => {
      try {
        return describePgDatabase(value);
      } catch {
        return "postgresql://***@***";
      }
    })
    .replace(/(password|pwd|secret|token)\s*[=:]\s*[^\s,;]+/gi, "$1=***");
}

main().catch((error) => {
  console.error(redactDatabaseError(error));
  process.exit(1);
});
