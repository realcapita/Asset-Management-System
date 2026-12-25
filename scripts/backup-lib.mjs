/**
 * Shared helpers for scripts/backup.mjs and scripts/restore.mjs.
 * Passwords are passed to pg_dump/pg_restore through the PGPASSWORD
 * environment variable only, never on the command line, and never printed.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { pgBaseUrl, pgDecodedPassword } from "../lib/pg-env.ts";

export const pg = createRequire(import.meta.url)("pg");

/** Databases this project must never restore into. */
export const NEVER_RESTORE_INTO = new Set(["real_capital_ims_handover", "postgres", "template0", "template1"]);

export function databaseName() {
  const u = pgBaseUrl();
  const fromUrl = decodeURIComponent(u.pathname.replace(/^\//, ""));
  return fromUrl || process.env.PGDATABASE || "";
}

export function urlFor(db) {
  const u = pgBaseUrl();
  u.pathname = `/${db}`;
  return u.toString();
}

export function assertDbName(db) {
  if (!/^[a-z0-9_]{1,63}$/.test(db)) throw new Error(`Invalid database name: ${db}`);
}

/** Finds a PostgreSQL client tool: PG_BIN, then PATH, then the usual install folders. */
export function pgTool(name) {
  const exe = process.platform === "win32" ? `${name}.exe` : name;
  const candidates = [];
  if (process.env.PG_BIN) candidates.push(path.join(process.env.PG_BIN, exe));
  for (const dir of (process.env.PATH || "").split(path.delimiter)) if (dir) candidates.push(path.join(dir, exe));
  if (process.platform === "win32") {
    const root = "C:\\Program Files\\PostgreSQL";
    if (fs.existsSync(root)) {
      for (const v of fs.readdirSync(root).sort((a, b) => Number(b) - Number(a))) candidates.push(path.join(root, v, "bin", exe));
    }
  } else {
    const root = "/usr/lib/postgresql";
    if (fs.existsSync(root)) {
      for (const v of fs.readdirSync(root).sort((a, b) => Number(b) - Number(a))) candidates.push(path.join(root, v, "bin", exe));
    }
  }
  const found = candidates.find((c) => fs.existsSync(c));
  if (!found) throw new Error(`${name} not found. Install the PostgreSQL client tools or set PG_BIN to their folder.`);
  return found;
}

/** Connection arguments without the password, plus an env that carries it. */
export function pgArgs(db) {
  const u = pgBaseUrl();
  const args = ["-h", u.hostname || "localhost", "-p", u.port || "5432", "-U", decodeURIComponent(u.username || "postgres"), "-d", db];
  const env = { ...process.env };
  const pw = pgDecodedPassword(u) || process.env.PGPASSWORD;
  if (pw) env.PGPASSWORD = pw;
  const ssl = u.searchParams.get("sslmode") || process.env.PGSSLMODE;
  if (ssl) env.PGSSLMODE = ssl;
  return { args, env };
}

export function run(tool, args, env) {
  const r = spawnSync(tool, args, { env, stdio: ["ignore", "inherit", "pipe"], encoding: "utf8" });
  if (r.status !== 0) {
    // pg tools do not print passwords; still strip anything URL-like.
    const err = String(r.stderr || "").replace(/postgres(ql)?:\/\/\S+/gi, "<url>");
    throw new Error(`${path.basename(tool)} failed (exit ${r.status}): ${err.trim().slice(0, 800)}`);
  }
}

export async function withClient(db, fn) {
  const client = new pg.Client({ connectionString: urlFor(db) });
  await client.connect();
  try { return await fn(client); } finally { await client.end(); }
}

/** Row count of every table in the public schema. */
export async function tableCounts(db, existing) {
  const count = async (c) => {
    const tables = (await c.query("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename")).rows.map((r) => r.tablename);
    const out = {};
    for (const t of tables) out[t] = Number((await c.query(`SELECT COUNT(*)::bigint AS n FROM "${t.replace(/"/g, '""')}"`)).rows[0].n);
    return out;
  };
  return existing ? count(existing) : withClient(db, count);
}

/** Version and checksum of the app data (all business data lives in app_state). */
export async function stateFingerprint(db, existing) {
  const read = async (c) => {
    const has = (await c.query("SELECT 1 FROM pg_tables WHERE schemaname = 'public' AND tablename = 'app_state'")).rows.length > 0;
    if (!has) return null;
    const r = (await c.query("SELECT version, md5(json::text) AS md5, length(json::text) AS bytes FROM app_state WHERE id = 1")).rows[0];
    return r ? { version: Number(r.version), md5: r.md5, bytes: Number(r.bytes) } : null;
  };
  return existing ? read(existing) : withClient(db, read);
}

export function sha256File(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

/** Every file under dir (relative paths with forward slashes) and its sha256. */
export function fileList(dir) {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) out[path.relative(dir, full).split(path.sep).join("/")] = sha256File(full);
    }
  };
  walk(dir);
  return out;
}

export function uploadDir() {
  return process.env.IMS_UPLOAD_DIR ? path.resolve(process.env.IMS_UPLOAD_DIR) : path.join(process.cwd(), "data", "uploads");
}

export function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
}
