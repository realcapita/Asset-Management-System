import fs from "node:fs";
import { Pool } from "pg";

import {
  adminDatabaseUrl,
  describePgDatabase,
} from "../lib/pg-env.ts";
import {
  CREDENTIALS_FILE,
  PORT,
  PROTECTED_MANUAL_TEST_DB,
  UPLOAD_DIR,
  assertPortFree,
  ensureManualTestAdmin,
  ensureManualTestCredential,
  loadManualEnv,
  manualDatabaseUrl,
  postManualLogin,
  readCredentialField,
  requireManualTestDatabaseName,
  spawnManualApp,
  stopManualApp,
  waitForManualApp,
} from "./manual-test-auth.mjs";

async function main() {
  // .env supplies only the PostgreSQL server credentials; the target database,
  // upload directory and port are overridden below for this launch.
  loadManualEnv();
  const dbName = requireManualTestDatabaseName();
  const manualUrl = manualDatabaseUrl();

  if (!fs.existsSync(CREDENTIALS_FILE)) {
    // The bootstrap helper can recreate it, but tell the owner what happened.
    console.log(`Manual test credentials were missing. A fresh local credential will be created at ${CREDENTIALS_FILE}.`);
  }

  const preferredUserId = readCredentialField(CREDENTIALS_FILE, "User ID");
  const adminPool = new Pool({ connectionString: adminDatabaseUrl() });
  const targetPool = new Pool({ connectionString: manualUrl });
  let credential;
  try {
    const found = await adminPool.query("SELECT 1 FROM pg_database WHERE datname = $1", [dbName]);
    if (found.rowCount === 0) {
      throw new Error(
        `Manual test database '${dbName}' is missing. Nothing was changed. ` +
        `${PROTECTED_MANUAL_TEST_DB} is protected and cannot be used or created by this script.`,
      );
    }
    const admin = await ensureManualTestAdmin(targetPool, preferredUserId);
    credential = await ensureManualTestCredential(targetPool, admin);
  } finally {
    await adminPool.end();
    await targetPool.end();
  }

  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  await assertPortFree(PORT);

  const child = spawnManualApp({
    port: PORT,
    databaseUrl: manualUrl,
    uploadDir: UPLOAD_DIR,
  });

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    void stopManualApp(child);
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  child.on("exit", (code, signal) => {
    process.exit(typeof code === "number" ? code : signal ? 1 : 0);
  });

  try {
    const baseUrl = `http://localhost:${PORT}`;
    await waitForManualApp(baseUrl, child);
    const login = await postManualLogin(baseUrl, credential.identifier, credential.password, credential.userId);
    if (!login.ok) {
      const detail = login.error ? `: ${login.error}` : "";
      throw new Error(`Manual login verification failed (HTTP ${login.status})${detail}. Run scripts/manual-test-recovery.mjs.`);
    }

    console.log(`Manual test DB: ${describePgDatabase(manualUrl)}`);
    console.log(`Manual test uploads: ${UPLOAD_DIR}`);
    console.log(`Credentials: ${CREDENTIALS_FILE}`);
    if (credential.rotated) {
      console.log("Manual test credential was refreshed in the credential file.");
    }
    console.log(`Manual login verified as ${login.user.name} (${login.user.role}).`);
    console.log(`Open: ${baseUrl}`);
  } catch (error) {
    await stopManualApp(child);
    throw error;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
