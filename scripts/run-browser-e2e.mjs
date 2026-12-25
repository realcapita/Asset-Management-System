import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { loadEnvFile } from "../lib/load-env.ts";
import {
  assertDisposableDatabaseName,
  describePgDatabase,
} from "../lib/pg-env.ts";
import {
  acquirePgTestRunLock,
  assertPgTestClusterIdentity,
  approvedPgTestUrl,
  configurePgTestTarget,
  resetDisposableDatabase,
} from "../tests/pg-test-target.ts";

/**
 * Runs the existing Playwright browser E2E scripts against an isolated,
 * disposable PostgreSQL database and upload directory.
 *
 * Safety:
 * - The target database name must pass the same fail-closed allowlist used by
 *   `npm test`; protected/production names are rejected before any SQL runs.
 * - Only the disposable scratch DB is dropped/recreated; no protected database
 *   or `data/` path is ever touched.
 * - The app runs on a separate port so an existing dev server is left alone.
 * - Connection strings/passwords are never printed (redacted description only).
 */
const ROOT = process.cwd();
const DB = process.env.E2E_DB ?? "rcims_ho_e2e_scratch";
assertDisposableDatabaseName(DB);
const PORT = Number(process.env.E2E_PORT ?? 3101);
const BASE = `http://localhost:${PORT}`;
const UPLOADS = process.env.IMS_E2E_UPLOAD_DIR
  ? path.resolve(process.env.IMS_E2E_UPLOAD_DIR)
  : path.join(process.env.LOCALAPPDATA || "", "Temp", "real-capita-ims-e2e-uploads");

loadEnvFile(path.join(ROOT, ".env"));
const e2ePassword = process.env.E2E_SUPER_ADMIN_PASSWORD;
// Random one-time setup code for the disposable server; never printed.
const setupCode = `e2e-${randomBytes(18).toString("base64url")}`;
if (!e2ePassword) {
  throw new Error("Refusing E2E launcher: set E2E_SUPER_ADMIN_PASSWORD explicitly.");
}
// Pin this launcher to an allowlisted disposable database on the approved local
// cluster before any DDL. The shared run lock serializes this launcher with the
// test runner, and the identity is inherited by every E2E child process.
configurePgTestTarget(DB);
const runLock = await acquirePgTestRunLock();
await assertPgTestClusterIdentity(DB);
const dbUrl = approvedPgTestUrl(DB);
console.log("E2E target (redacted):", describePgDatabase(dbUrl));

await resetDisposableDatabase(DB);
console.log("Fresh disposable database ready:", DB);
fs.mkdirSync(UPLOADS, { recursive: true });

const nextBin = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
let child;
function startApp() {
  child = spawn(process.execPath, [nextBin, "start", "-p", String(PORT)], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATABASE_URL: dbUrl,
      SETUP_CODE: setupCode,
      USE_POSTGRES: "true",
      PGDATABASE: DB,
      IMS_UPLOAD_DIR: UPLOADS,
      PORT: String(PORT),
    },
    stdio: "ignore",
  });
}
async function stopApp() {
  if (child && child.exitCode === null && child.signalCode === null) {
    if (process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
  }
  child = undefined;
}
async function waitForApp() {
  for (let i = 0; i < 120; i++) {
    if (!child || child.exitCode !== null || child.signalCode !== null) break;
    try {
      const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return true;
    } catch {}
    await sleep(500);
  }
  return false;
}
process.on("SIGINT", () => {
  void stopApp().then(async () => {
    await runLock.release();
    process.exit(130);
  });
});

startApp();
if (!await waitForApp()) {
  await stopApp();
  await runLock.release();
  console.error("App did not become ready on", BASE);
  process.exit(1);
}
console.log("App ready at", BASE);

function runScript(name, rel) {
  console.log(`\n########## E2E ${name} ##########`);
  return spawnSync(process.execPath, ["--experimental-strip-types", path.join(ROOT, rel)], {
    cwd: ROOT,
    env: {
      ...process.env,
      E2E_BASE_URL: BASE,
      E2E_SCRIPT_APPROVED: "1",
      E2E_SUPER_ADMIN_PASSWORD: e2ePassword,
      E2E_SETUP_CODE: setupCode,
    },
    stdio: "inherit",
  });
}

const scripts = [
  ["setup", "scripts/app-setup.ts"],
  ["fixtures", "scripts/e2e-seed-fixtures.ts"],
  ["privacy", "scripts/check-private.mjs"],
  ["auth", "scripts/app-e2e-auth.ts"],
  ["inventory", "scripts/app-e2e-inventory.ts"],
  ["returns", "scripts/app-e2e-returns.ts"],
  ["clearance", "scripts/app-e2e-clearance.ts"],
  ["security", "scripts/app-e2e-security.ts"],
  ["viewports", "scripts/app-e2e-viewports.ts"],
  ["ui-cleanup", "scripts/app-e2e-ui-cleanup.ts"],
  ["assets", "scripts/app-e2e-assets.ts"],
  ["handover", "scripts/app-e2e-handover.ts"],
];
// Optional: E2E_ONLY=assets,handover runs setup + fixtures + the named scripts.
const only = (process.env.E2E_ONLY ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const selected = only.length ? scripts.filter(([name]) => ["setup", "fixtures", "privacy", ...only].includes(name)) : scripts;
const summary = [];
for (const [name, rel] of selected) summary.push([name, runScript(name, rel).status ?? 1]);

// Verify PostgreSQL persistence across a full application process restart.
await stopApp();
startApp();
if (await waitForApp()) {
  summary.push(["restart-persistence", runScript("restart-persistence", "scripts/e2e-verify-restart.ts").status ?? 1]);
} else {
  console.log("\n########## E2E restart-persistence: app failed to restart ##########");
  summary.push(["restart-persistence", 1]);
}
await stopApp();
await runLock.release();

console.log("\n########## E2E SUMMARY ##########");
for (const [name, code] of summary) console.log(`${name}: ${code === 0 ? "PASS" : "FAIL(" + code + ")"}`);
process.exit(summary.every(([, c]) => c === 0) ? 0 : 1);
