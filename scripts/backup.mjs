/**
 * Backup of the database AND the uploaded files.
 *
 *   npm run backup                      database from .env, uploads from IMS_UPLOAD_DIR
 *   npm run backup -- --db NAME         another database (same server and user)
 *   npm run backup -- --out FOLDER      where backups go (default: BACKUP_DIR or ./backups)
 *
 * Creates backups/<date_time>/ with:
 *   database.dump   pg_dump custom format (restore with npm run restore)
 *   uploads/        copy of every uploaded file
 *   manifest.json   table row counts and file checksums, used to check a restore
 *
 * Nothing is deleted. Passwords are never printed.
 */
import fs from "node:fs";
import path from "node:path";
import { loadEnvFile } from "../lib/load-env.ts";
import { assertDbName, databaseName, fileList, pgArgs, pgTool, run, stamp, stateFingerprint, tableCounts, uploadDir, withClient } from "./backup-lib.mjs";

// Show a short message instead of a stack trace.
process.on("uncaughtException", (e) => { console.error("ERROR:", e instanceof Error ? e.message : String(e)); process.exit(1); });
loadEnvFile(path.join(process.cwd(), ".env"));
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };

const db = arg("--db") || databaseName();
assertDbName(db);
const uploads = arg("--uploads") ? path.resolve(arg("--uploads")) : uploadDir();
const root = path.resolve(arg("--out") || process.env.BACKUP_DIR || path.join(process.cwd(), "backups"));
const dir = path.join(root, `${stamp()}_${db}`);
fs.mkdirSync(dir, { recursive: true });

console.log("Backing up database:", db);
const { args, env } = pgArgs(db);
// Count rows and dump from the SAME snapshot, so the manifest matches the dump
// even while people keep working in the app.
let state = null;
const counts = await withClient(db, async (c) => {
  await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const snapshot = (await c.query("SELECT pg_export_snapshot() AS s")).rows[0].s;
  const n = await tableCounts(db, c);
  state = await stateFingerprint(db, c);
  run(pgTool("pg_dump"), [...args, "--format=custom", "--no-owner", "--no-privileges", `--snapshot=${snapshot}`, "--file", path.join(dir, "database.dump")], env);
  await c.query("COMMIT");
  return n;
});
let files = {};
if (fs.existsSync(uploads)) {
  fs.cpSync(uploads, path.join(dir, "uploads"), { recursive: true });
  files = fileList(path.join(dir, "uploads"));
  const original = fileList(uploads);
  for (const [name, sum] of Object.entries(original)) {
    if (files[name] !== sum) throw new Error(`Upload copy check failed for ${name}`);
  }
} else {
  fs.mkdirSync(path.join(dir, "uploads"));
  console.log("Uploads folder not found; the backup has no uploaded files.");
}

const manifest = {
  createdAt: new Date().toISOString(),
  database: db,
  app: "real-capita-ims",
  tableCounts: counts,
  appState: state,
  uploadFiles: files,
};
fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
const rows = Object.values(counts).reduce((a, b) => a + b, 0);
console.log(`Backup done: ${dir}`);
console.log(`  ${Object.keys(counts).length} tables, ${rows} rows, ${Object.keys(files).length} uploaded files`);
