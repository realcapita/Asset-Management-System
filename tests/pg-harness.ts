import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { acquirePgTestRunLock, assertPgTestClusterIdentity, configurePgTestTarget, resetDisposableDatabase } from "./pg-test-target.ts";

export type PgHarness = {
  name: string;
  root: string;
  uploadsDir: string;
  cleanup: () => Promise<void>;
};

export async function setupPgHarness(name = "rcims_ho_integration_test"): Promise<PgHarness> {
  configurePgTestTarget(name);
  // Hold the shared run lock for this process unless the parent runner already
  // holds it and marked the child environment.
  const runLock = await acquirePgTestRunLock();
  try {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "pids-pg-test-"));
    const uploadsDir = path.join(root, "uploads");
    fs.mkdirSync(uploadsDir, { recursive: true });
    process.env.IMS_UPLOAD_DIR = uploadsDir;
    // Verify the physical cluster before dropping/creating the scratch DB.
    await assertPgTestClusterIdentity(name);
    await resetDisposableDatabase(name);
    const pg = await import("../lib/db-pg.ts");
    await pg.initializeSchema();
    return {
      name,
      root,
      uploadsDir,
      async cleanup() {
        try { await pg.closePool(); } catch {}
        try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
        await runLock.release();
      },
    };
  } catch (error) {
    await runLock.release();
    throw error;
  }
}
