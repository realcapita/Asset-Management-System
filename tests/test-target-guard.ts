import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { APPROVED_DISPOSABLE_DB_NAMES, PROTECTED_DATABASE_NAMES } from "../lib/pg-env.ts";

// One source of truth for the name policy. Production helpers and test guards
// must not drift into allowing different scratch databases.
export const PROTECTED_DB_NAMES = PROTECTED_DATABASE_NAMES;
export { APPROVED_DISPOSABLE_DB_NAMES } from "../lib/pg-env.ts";

const UNSAFE_DB_RE = /(prod|production|live|main|primary)/i;

export function isApprovedDisposableDatabaseName(name: string): boolean {
  return APPROVED_DISPOSABLE_DB_NAMES.has(name);
}

export function assertApprovedDisposableDatabaseName(name: string): void {
  if (typeof name !== "string" || !name.trim()) {
    throw new Error("Database target is missing or empty; refusing fail-closed.");
  }
  const db = name.trim();
  if (PROTECTED_DB_NAMES.has(db)) {
    throw new Error(`Refusing protected database target: ${db}`);
  }
  if (!/^[a-z0-9_]+$/.test(db)) {
    throw new Error(`Refusing invalid database name format: ${db}`);
  }
  if (UNSAFE_DB_RE.test(db)) {
    throw new Error(`Refusing unsafe database name: ${db}`);
  }
  if (!isApprovedDisposableDatabaseName(db)) {
    throw new Error(
      `Refusing unknown/non-allowlisted database target: ${db}. Only explicitly approved disposable scratch databases are allowed.`,
    );
  }
}

/**
 * Test databases may only be dropped/created on the approved local CI/dev
 * cluster. A valid scratch database name on a remote or non-standard port is
 * still unsafe, so host/port identity is checked independently of the name.
 */
export const APPROVED_PG_TEST_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
export const APPROVED_PG_TEST_PORT = "5432";

function normalizePgHost(host: string): string {
  return host.trim().toLowerCase().replace(/^\[/, "").replace(/\]$/, "");
}

export function assertApprovedPgTestHostParts(hostValue: string | undefined, portValue: string | undefined): void {
  const host = normalizePgHost(hostValue || "localhost");
  const port = String(portValue || APPROVED_PG_TEST_PORT);
  if (!APPROVED_PG_TEST_HOSTS.has(host)) {
    throw new Error(`Refusing PostgreSQL test target host: ${host}. Only the approved local disposable cluster is allowed.`);
  }
  if (port !== APPROVED_PG_TEST_PORT) {
    throw new Error(`Refusing PostgreSQL test target port: ${port}. Only the approved local disposable cluster port is allowed.`);
  }
}

export function assertApprovedPgTestHost(urlValue: string | URL): URL {
  const url = urlValue instanceof URL ? urlValue : new URL(urlValue);
  // node-postgres also accepts socket: URLs, where the authority is parsed as
  // a domain socket path rather than a host. Only TCP PostgreSQL schemes may
  // authorize scratch DDL.
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new Error(`Refusing PostgreSQL test target scheme: ${url.protocol}`);
  }
  // node-postgres lets URL query parameters override the parsed host, port,
  // user, password and database. Reject all query parameters so an approved
  // authority cannot be redirected to an unapproved cluster.
  if ([...url.searchParams.keys()].length > 0) {
    throw new Error("Refusing PostgreSQL test target with URL query parameters; connection overrides are not allowed.");
  }
  assertApprovedPgTestHostParts(url.hostname, url.port || APPROVED_PG_TEST_PORT);
  return url;
}

export function extractDatabaseNameFromUrl(urlValue: string | undefined): string {
  if (!urlValue || !urlValue.trim()) {
    throw new Error("DATABASE_URL/PG target is missing; refusing fail-closed.");
  }
  let url: URL;
  try {
    url = new URL(urlValue);
  } catch {
    throw new Error("Database URL is invalid; refusing fail-closed.");
  }
  const name = decodeURIComponent(url.pathname.replace(/^\//, "")).trim();
  if (!name) throw new Error("Database name missing from URL; refusing fail-closed.");
  return name;
}

export function assertSafePgTestDatabaseUrl(urlValue: string | URL | undefined): string {
  const url = urlValue instanceof URL ? urlValue : (() => {
    if (!urlValue || !urlValue.trim()) {
      throw new Error("DATABASE_URL/PG target is missing; refusing fail-closed.");
    }
    try { return new URL(urlValue); } catch { throw new Error("Database URL is invalid; refusing fail-closed."); }
  })();
  const name = extractDatabaseNameFromUrl(url.toString());
  assertApprovedDisposableDatabaseName(name);
  assertApprovedPgTestHost(url);
  return name;
}

function canonicalExisting(pathValue: string): string {
  return fs.realpathSync(pathValue);
}

function canonicalForTarget(pathValue: string): string {
  const resolved = path.resolve(pathValue);
  let current = resolved;
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  const realAncestor = fs.realpathSync(current);
  const suffix = path.relative(current, resolved);
  return path.normalize(path.join(realAncestor, suffix));
}

function isPathInside(child: string, parent: string): boolean {
  const rel = path.relative(path.normalize(parent), path.normalize(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function repoRoot(): string {
  return path.resolve(process.cwd());
}

export function protectedSqlitePath(): string {
  return path.normalize(path.resolve(repoRoot(), "data", "pids.sqlite"));
}

export function protectedUploadsDir(): string {
  return path.normalize(path.resolve(repoRoot(), "data", "uploads"));
}

export function isWithinProtectedUploads(targetPath: string): boolean {
  const target = canonicalForTarget(targetPath);
  const uploads = canonicalForTarget(protectedUploadsDir());
  return isPathInside(target, uploads);
}

export function assertSafeDisposableSqlitePath(dbPath: string): string {
  if (!dbPath || !dbPath.trim()) throw new Error("SQLite test path is missing; refusing fail-closed.");
  const resolved = canonicalForTarget(dbPath);
  const protectedDb = canonicalForTarget(protectedSqlitePath());
  if (path.normalize(resolved).toLowerCase() === path.normalize(protectedDb).toLowerCase()) {
    throw new Error("Refusing protected SQLite database: data/pids.sqlite");
  }
  if (isWithinProtectedUploads(resolved)) {
    throw new Error("Refusing SQLite path inside protected data/uploads.");
  }
  const tmp = canonicalExisting(os.tmpdir());
  if (!isPathInside(resolved, tmp)) {
    throw new Error(`Refusing SQLite path outside disposable temp storage: ${resolved}`);
  }
  assertNoSymlinkEscape(resolved, tmp);
  return resolved;
}

export function assertSafeDisposableUploadDir(dirPath: string): string {
  if (!dirPath || !dirPath.trim()) throw new Error("IMS_UPLOAD_DIR is missing; refusing fail-closed.");
  const resolved = canonicalForTarget(dirPath);
  const uploads = canonicalForTarget(protectedUploadsDir());
  if (path.normalize(resolved).toLowerCase() === path.normalize(uploads).toLowerCase() || isPathInside(resolved, uploads)) {
    throw new Error("Refusing protected/original upload directory: data/uploads");
  }
  const tmp = canonicalExisting(os.tmpdir());
  if (!isPathInside(resolved, tmp)) {
    throw new Error(`Refusing upload dir outside disposable temp storage: ${resolved}`);
  }
  assertNoSymlinkEscape(resolved, tmp);
  return resolved;
}

export function assertNoSymlinkEscape(targetPath: string, allowedRoot: string): void {
  const resolvedTarget = path.resolve(targetPath);
  const resolvedRoot = path.resolve(allowedRoot);
  let current = resolvedRoot;
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`Path escapes allowed root: ${resolvedTarget}`);
  }
  const parts = rel.split(path.sep).filter(Boolean);
  for (const part of parts) {
    current = path.join(current, part);
    if (fs.existsSync(current)) {
      const st = fs.lstatSync(current);
      if (st.isSymbolicLink()) {
        const real = fs.realpathSync(current);
        if (!isPathInside(real, canonicalExisting(resolvedRoot))) {
          throw new Error(`Symlink escape detected at ${current}`);
        }
      }
    }
  }
}

export function assertSafePgTestEnv(env: NodeJS.ProcessEnv = process.env): string {
  const url = env.DATABASE_URL?.trim();
  const pgDb = env.PGDATABASE?.trim();
  if (url) return assertSafePgTestDatabaseUrl(url);
  if (pgDb) {
    assertApprovedDisposableDatabaseName(pgDb);
    assertApprovedPgTestHostParts(env.PGHOST, env.PGPORT);
    return pgDb;
  }
  throw new Error("No PostgreSQL test target configured; refusing fail-closed.");
}

export function snapshotEnv(keys: string[]): Record<string, string | undefined> {
  const snap: Record<string, string | undefined> = {};
  for (const k of keys) snap[k] = process.env[k];
  return snap;
}

export function restoreEnv(snap: Record<string, string | undefined>): void {
  for (const [k, v] of Object.entries(snap)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
}
