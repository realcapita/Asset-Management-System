/**
 * Runs Real Capita IMS against the separate DEMO database for manual testing.
 *
 *   npm run demo          start (creates the demo database the first time)
 *   npm run demo:reset    empty the demo database and start again
 *
 * - Database: always `real_capital_ims_demo` (never the owner or handover DB).
 * - Uploads:  data/uploads-demo-db (separate from the real uploads folder).
 * - Address:  http://localhost:3200
 * - Setup code: a random code is written to data/demo-setup-code.txt the first
 *   time. Open that file and paste the code on the setup screen.
 * - Uses the production build (.next). If there is none, it builds first.
 * - Press Ctrl+C to stop. Passwords and connection strings are never printed.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { loadEnvFile } from "../lib/load-env.ts";
import { pgBaseUrl } from "../lib/pg-env.ts";

const DEMO_DB = "real_capital_ims_demo";
const NEVER = new Set(["real_capital_ims_owner", "real_capital_ims_handover"]);
if (NEVER.has(DEMO_DB)) throw new Error("Refusing: the demo must never use the owner or handover database.");

const ROOT = process.cwd();
const PORT = Number(process.env.DEMO_PORT ?? 3200);
const DATA = path.join(ROOT, "data");
const UPLOADS = path.join(DATA, "uploads-demo-db");
const CODE_FILE = path.join(DATA, "demo-setup-code.txt");
const reset = process.argv.includes("--reset");

// Show a short message instead of a stack trace.
process.on("uncaughtException", (e) => { console.error("ERROR:", e instanceof Error ? e.message : String(e)); process.exit(1); });
loadEnvFile(path.join(ROOT, ".env"));
const pg = createRequire(import.meta.url)("pg");

function urlFor(db) {
  const u = pgBaseUrl();
  u.pathname = `/${db}`;
  return u.toString();
}

async function withAdmin(fn) {
  const client = new pg.Client({ connectionString: urlFor("postgres") });
  await client.connect();
  try { return await fn(client); } finally { await client.end(); }
}

await withAdmin(async (c) => {
  const exists = (await c.query("SELECT 1 FROM pg_database WHERE datname = $1", [DEMO_DB])).rows.length > 0;
  if (exists && reset) {
    await c.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", [DEMO_DB]);
    await c.query(`DROP DATABASE "${DEMO_DB}"`);
    console.log("Demo database emptied.");
  }
  if (!exists || reset) {
    await c.query(`CREATE DATABASE "${DEMO_DB}"`);
    console.log("Demo database ready:", DEMO_DB);
  } else {
    console.log("Using the existing demo database:", DEMO_DB);
  }
});

fs.mkdirSync(DATA, { recursive: true });
if (reset && fs.existsSync(UPLOADS)) {
  // Keep old demo uploads (never delete files): rename the folder instead.
  const kept = `${UPLOADS}-old-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  fs.renameSync(UPLOADS, kept);
  console.log("Old demo uploads kept in", path.relative(ROOT, kept));
}
fs.mkdirSync(UPLOADS, { recursive: true });
if (reset || !fs.existsSync(CODE_FILE)) {
  fs.writeFileSync(CODE_FILE, `demo-${crypto.randomBytes(12).toString("base64url")}\n`, { mode: 0o600 });
}
const setupCode = fs.readFileSync(CODE_FILE, "utf8").trim();

const nextBin = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");
if (!fs.existsSync(path.join(ROOT, ".next", "BUILD_ID"))) {
  console.log("No production build found. Building first (this takes a few minutes)...");
  const b = spawnSync(process.execPath, [nextBin, "build"], {
    cwd: ROOT, stdio: "inherit",
    env: { ...process.env, NEXT_TELEMETRY_DISABLED: "1" },
  });
  if (b.status !== 0) process.exit(b.status ?? 1);
}

const child = spawn(process.execPath, [nextBin, "start", "-p", String(PORT)], {
  cwd: ROOT,
  stdio: "inherit",
  env: {
    ...process.env,
    NODE_ENV: "production",
    DATABASE_URL: urlFor(DEMO_DB),
    PGDATABASE: DEMO_DB,
    USE_POSTGRES: "true",
    IMS_UPLOAD_DIR: UPLOADS,
    SETUP_CODE: setupCode,
    PORT: String(PORT),
  },
});
console.log(`\nDemo starting at http://localhost:${PORT}`);
console.log("First time: the setup code is in data/demo-setup-code.txt");
console.log("Press Ctrl+C to stop.\n");

const stop = () => {
  if (child.exitCode === null) {
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else child.kill("SIGTERM");
  }
};
process.on("SIGINT", () => { stop(); process.exit(0); });
process.on("SIGTERM", () => { stop(); process.exit(0); });
child.on("exit", (code) => process.exit(code ?? 0));
