export const REPO_ROOT = process.cwd();

/**
 * Pure, import-safe PostgreSQL environment helpers.
 *
 * This module lives in the server graph (lib/db-pg.ts imports it), so it must
 * not perform filesystem access — Turbopack static analysis rejects that in
 * server code. loadEnvFile() lives in lib/load-env.ts, which is imported only
 * by CLI entry points and test runners.
 */

/** Databases that must never be treated as test scratch databases. */
export const PROTECTED_DATABASE_NAMES = new Set([
  "real_capital_ims_test",
  "real_capital_ims_dev",
  "real_capital_ims_handover",
  "real_capital_ims_owner",
  "real_capital_ims_demo",
  "real_capital_ims_manual_test",
  "real_capital_ims_recovery_b",
]);
const UNSAFE_DATABASE_RE = /(prod|production|live|main|primary)/i;

/**
 * Explicit allowlist for disposable scratch databases used by tests/scripts.
 * Unknown names are rejected by default. Keep this list exact; do not add
 * wildcard patterns that could authorize non-disposable databases.
 */
export const APPROVED_DISPOSABLE_DB_NAMES = new Set([
  "rcims_ho_setup_test",
  "rcims_ho_e2e_scratch",
  "rcims_ho_e2e_verify",
  "rcims_ho_integration_test",
  "rcims_ho_readiness_test",
  "rcims_ho_recovery_scratch",
]);

export function isApprovedDisposableDatabaseName(name: string): boolean {
  return APPROVED_DISPOSABLE_DB_NAMES.has(name);
}

/**
 * Decoded password of a URL, or undefined when the URL carries none.
 * URL.password returns the percent-encoded form for non-special schemes;
 * pg decodes such values when parsing connection strings, so helpers decode
 * here to keep one canonical literal-password form everywhere.
 */
export function pgDecodedPassword(url: URL): string | undefined {
  if (!url.password) return undefined;
  try {
    return decodeURIComponent(url.password);
  } catch {
    return url.password;
  }
}

/**
 * Base database URL from the environment:
 * - DATABASE_URL when present (pathname of any database name).
 * - Otherwise PGUSER/PGHOST/PGPORT/PGDATABASE.
 * Username defaults to `postgres`, host to `localhost`, port to 5432.
 *
 * This function must stay pure: callers running under Node must call
 * loadEnvFile() first if they want .env values visible in process.env.
 */
export function pgBaseUrl(): URL {
  const url = new URL(process.env.DATABASE_URL?.trim() || "postgresql://localhost:5432");
  url.username = url.username || process.env.PGUSER || "postgres";
  url.hostname = url.hostname || process.env.PGHOST || "localhost";
  url.port = url.port || process.env.PGPORT || "5432";
  // Prefer the URL-derived password: DATABASE_URL is the canonical source of
  // truth (its password is percent-decoded by pgDecodedPassword). PGPASSWORD
  // is only used when the URL carries no password.
  const password = pgDecodedPassword(url) || process.env.PGPASSWORD;
  if (password) url.password = password;
  return url;
}

/**
 * True when the URL carries a non-empty password. SCRAM authentication
 * requires a string password; an empty/undefined password yields the
 * cryptic "client password must be a string" error from pg.
 */
export function hasPgPassword(url: URL): boolean {
  return url.password !== "" && url.password !== undefined;
}

/**
 * Returns the connection string for `name`, inheriting credentials from the
 * base environment. Refuses protected names and anything that does not look
 * like a disposable lowercase identifier (defensive guard against scripts
 * being pointed at real data).
 */
export function disposableDatabaseUrl(name: string): string {
  assertDisposableDatabaseName(name);
  const url = pgBaseUrl();
  url.pathname = "/" + name;
  return url.toString();
}

export function assertDisposableDatabaseName(name: string): void {
  if (typeof name !== "string" || !name.trim()) {
    throw new Error("Refusing to use missing database name");
  }
  const db = name.trim();
  if (PROTECTED_DATABASE_NAMES.has(db)) {
    throw new Error(`Refusing to use protected database name: ${db}`);
  }
  if (!/^[a-z0-9_]+$/.test(db)) {
    throw new Error(`Refusing to use non-lowercase-identifier database name: ${db}`);
  }
  if (UNSAFE_DATABASE_RE.test(db)) {
    throw new Error(`Refusing to use non-disposable database name: ${db}`);
  }
  if (!isApprovedDisposableDatabaseName(db)) {
    throw new Error(`Refusing unknown/non-allowlisted database name: ${db}`);
  }
}

/**
 * Connection string for the canonical PostgreSQL "postgres" maintenance
 * database, derived from the base environment.
 */
export function adminDatabaseUrl(): string {
  const url = pgBaseUrl();
  url.pathname = "/postgres";
  return url.toString();
}

/** Redacted URL description for logging/diagnostics; never prints secrets. */
export function describePgDatabase(urlString: string): string {
  const url = new URL(urlString);
  const user = url.username ? url.username + ":***@" : "";
  return `${url.protocol}//${user}${url.host}${url.pathname}`;
}
