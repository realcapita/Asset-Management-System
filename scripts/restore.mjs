/**
 * Restore a backup made by `npm run backup`.
 *
 *   npm run restore -- BACKUP_FOLDER --db NAME --yes
 *        restore into a NEW database NAME (it must not exist yet)
 *
 *   npm run restore -- BACKUP_FOLDER --db NAME --replace --yes
 *        replace database NAME (stop the app first). The old database is
 *        renamed to NAME_before_restore_<date> first, so nothing is lost.
 *
 *   --uploads FOLDER   where to put the uploaded files (default IMS_UPLOAD_DIR
 *                      or ./data/uploads). An existing folder is renamed to
 *                      FOLDER-before-restore-<date> first, never deleted.
 *
 * After restoring, row counts and file checksums are compared with
 * manifest.json. Passwords are never printed.
 */
import fs from "node:fs";
import path from "node:path";
import { loadEnvFile } from "../lib/load-env.ts";
import {
  NEVER_RESTORE_INTO, assertDbName, fileList, pgArgs, pgTool, run, stamp, stateFingerprint, tableCounts, uploadDir, withClient,
} from "./backup-lib.mjs";

// Show a short message instead of a stack trace.
process.on("uncaughtException", (e) => { console.error("ERROR:", e instanceof Error ? e.message : String(e)); process.exit(1); });
loadEnvFile(path.join(process.cwd(), ".env"));
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const flag = (name) => process.argv.includes(name);

const folder = process.argv[2] && !process.argv[2].startsWith("--") ? path.resolve(process.argv[2]) : "";
const db = arg("--db") || "";
const replace = flag("--replace");
if (!folder || !db || !flag("--yes")) {
  console.error("Usage: npm run restore -- BACKUP_FOLDER --db NAME [--replace] [--uploads FOLDER] --yes");
  process.exit(2);
}
assertDbName(db);
if (NEVER_RESTORE_INTO.has(db)) throw new Error(`Refusing to restore into ${db}.`);
const manifestFile = path.join(folder, "manifest.json");
const dump = path.join(folder, "database.dump");
if (!fs.existsSync(manifestFile) || !fs.existsSync(dump)) throw new Error("This folder is not a backup (manifest.json or database.dump missing).");
const manifest = JSON.parse(fs.readFileSync(manifestFile, "utf8"));
const uploads = arg("--uploads") ? path.resolve(arg("--uploads")) : uploadDir();

// 1. Prepare the target database.
const when = stamp().replace(/-/g, "_").toLowerCase();
await withClient("postgres", async (c) => {
  const exists = (await c.query("SELECT 1 FROM pg_database WHERE datname = $1", [db])).rows.length > 0;
  if (exists && !replace) throw new Error(`Database ${db} already exists. Use --replace to replace it (the old one is kept under a new name).`);
  if (exists) {
    const kept = `${db}_before_restore_${when}`.slice(0, 63);
    await c.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()", [db]);
    await c.query(`ALTER DATABASE "${db}" RENAME TO "${kept}"`);
    console.log(`Old database kept as: ${kept}`);
  }
  await c.query(`CREATE DATABASE "${db}"`);
});

// 2. Restore the database.
console.log("Restoring database into:", db);
const { args, env } = pgArgs(db);
run(pgTool("pg_restore"), [...args, "--no-owner", "--no-privileges", "--exit-on-error", dump], env);

// 3. Restore uploaded files.
if (fs.existsSync(uploads) && fs.readdirSync(uploads).length > 0) {
  const kept = `${uploads}-before-restore-${stamp()}`;
  fs.renameSync(uploads, kept);
  console.log("Old uploads folder kept as:", kept);
}
fs.mkdirSync(uploads, { recursive: true });
const src = path.join(folder, "uploads");
if (fs.existsSync(src)) fs.cpSync(src, uploads, { recursive: true });

// 4. Check the result against the manifest.
const counts = await tableCounts(db);
const problems = [];
for (const [table, n] of Object.entries(manifest.tableCounts ?? {})) {
  if (counts[table] !== n) problems.push(`table ${table}: expected ${n} rows, found ${counts[table] ?? "missing"}`);
}
const state = await stateFingerprint(db);
if (JSON.stringify(state) !== JSON.stringify(manifest.appState ?? null)) problems.push("app data (app_state) differs from the backup");
const files = fileList(uploads);
for (const [name, sum] of Object.entries(manifest.uploadFiles ?? {})) {
  if (files[name] !== sum) problems.push(`file ${name}: missing or changed`);
}
if (problems.length) {
  console.error("RESTORE CHECK FAILED:\n  " + problems.join("\n  "));
  process.exit(1);
}
const rows = Object.values(counts).reduce((a, b) => a + b, 0);
console.log(`Restore done and checked: ${Object.keys(counts).length} tables, ${rows} rows, ${Object.keys(manifest.uploadFiles ?? {}).length} uploaded files match the backup.`);
if (process.env.DATABASE_URL && !process.env.DATABASE_URL.includes(`/${db}`)) {
  console.log(`Note: the app's .env does not point to ${db}. Change the database name in DATABASE_URL if the app should use it.`);
}
