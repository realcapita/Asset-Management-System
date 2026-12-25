import { Client, Pool } from "pg";
import { loadEnvFile } from "../lib/load-env.ts";
import { pgBaseUrl } from "../lib/pg-env.ts";
import {
  assertApprovedDisposableDatabaseName,
  assertApprovedPgTestHost,
  assertApprovedPgTestHostParts,
  assertSafePgTestDatabaseUrl,
} from "./test-target-guard.ts";

/**
 * Test-only PostgreSQL target helpers.
 *
 * Every PostgreSQL suite must pin its connection to an exact allowlisted
 * disposable database before importing lib/db-pg.ts. An unapproved ambient
 * DATABASE_URL is stripped down to its server credentials and never used as a
 * database target.
 */

/**
 * Builds a fresh test URL with no query string or fragment. The base URL is
 * validated first, so a pg connection override cannot survive into a scratch
 * target even when a caller forgets to re-check it later.
 */
export function approvedPgTestUrl(name: string): string {
  assertApprovedDisposableDatabaseName(name);
  loadEnvFile();
  const url = pgBaseUrl();
  assertApprovedPgTestHost(url);
  url.search = "";
  url.hash = "";
  url.pathname = "/" + name;
  const target = url.toString();
  assertSafePgTestDatabaseUrl(target);
  return target;
}

/** Maintenance-database URL on the same validated local cluster. */
export function approvedPgAdminUrl(): string {
  loadEnvFile();
  const url = pgBaseUrl();
  assertApprovedPgTestHost(url);
  url.search = "";
  url.hash = "";
  url.pathname = "/postgres";
  return url.toString();
}

export function configurePgTestTarget(name: string): string {
  assertApprovedDisposableDatabaseName(name);
  loadEnvFile();

  const current = process.env.DATABASE_URL?.trim();
  if (current) {
    try {
      assertSafePgTestDatabaseUrl(current);
    } catch {
      // An ambient app URL may point at a real database. Reuse only its
      // credentials, and only when its server is the approved local cluster.
      const url = assertApprovedPgTestHost(current);
      process.env.PGUSER ||= decodeURIComponent(url.username);
      process.env.PGHOST ||= url.hostname;
      process.env.PGPORT ||= url.port || "5432";
      if (url.password) process.env.PGPASSWORD ||= decodeURIComponent(url.password);
      delete process.env.DATABASE_URL;
    }
  }
  assertApprovedPgTestHostParts(process.env.PGHOST, process.env.PGPORT);

  process.env.DATABASE_URL = approvedPgTestUrl(name);
  process.env.USE_POSTGRES = "true";
  return process.env.DATABASE_URL;
}

/**
 * Reads the physical cluster identifier from an allowlisted scratch database.
 * The value is pinned into the child test environment so no suite can silently
 * switch to a different cluster that happens to have the same database name.
 */
export async function assertPgTestClusterIdentity(
  name?: string,
): Promise<string> {
  const urlString = name ? approvedPgTestUrl(name) : approvedPgAdminUrl();
  const url = assertApprovedPgTestHost(urlString);
  if (name) assertSafePgTestDatabaseUrl(url.toString());
  const client = new Client({
    connectionString: url.toString(),
    options: "-c default_transaction_read_only=on",
  });
  await client.connect();
  try {
    await client.query("BEGIN READ ONLY");
    const result = await client.query<{ system_identifier: string }>(
      "SELECT system_identifier::text AS system_identifier FROM pg_control_system()",
    );
    const identifier = result.rows[0]?.system_identifier;
    if (!identifier) throw new Error("Could not determine PostgreSQL cluster identity; refusing fail-closed.");
    const expected = process.env.PG_TEST_CLUSTER_SYSTEM_ID?.trim();
    if (expected && expected !== identifier) {
      throw new Error("PostgreSQL cluster identity mismatch; refusing to run tests against a different cluster.");
    }
    process.env.PG_TEST_CLUSTER_SYSTEM_ID = identifier;
    return identifier;
  } finally {
    try { await client.query("ROLLBACK"); } catch {}
    await client.end();
  }
}

/** Creates an allowlisted scratch database when absent. Never touches protected DBs. */
export async function ensureDisposableDatabase(name: string): Promise<void> {
  assertApprovedDisposableDatabaseName(name);
  await assertPgTestClusterIdentity();
  const pool = new Pool({ connectionString: approvedPgAdminUrl() });
  try {
    const found = await pool.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
    if (found.rows.length === 0) {
      await pool.query(`CREATE DATABASE ${name}`);
    }
  } finally {
    await pool.end();
  }
}

/** Resets an allowlisted disposable scratch database. Never touches protected DBs. */
export async function resetDisposableDatabase(name: string): Promise<void> {
  assertApprovedDisposableDatabaseName(name);
  // Identity is verified before any DDL even if a caller forgot to do it first.
  await assertPgTestClusterIdentity();
  // pg_advisory_lock is session-scoped. A pool can route the lock, DROP and
  // CREATE to different connections, so use one dedicated client for the whole
  // critical section.
  const client = new Client({ connectionString: approvedPgAdminUrl() });
  await client.connect();
  try {
    await client.query("SELECT pg_advisory_lock(hashtext($1))", [`pids-reset:${name}`]);
    await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    try {
      await client.query(`CREATE DATABASE ${name}`);
    } catch (error) {
      const code = (error as { code?: string } | null)?.code;
      const msg = error instanceof Error ? error.message : String(error);
      if (code === "42P04" || /already exists/i.test(msg)) {
        await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
        await client.query(`CREATE DATABASE ${name}`);
      } else {
        throw error;
      }
    }
  } finally {
    try { await client.query("SELECT pg_advisory_unlock(hashtext($1))", [`pids-reset:${name}`]); } catch {}
    await client.end();
  }
}

/**
 * Cluster-scoped run lock shared by every destructive entry point. The parent
 * test runner sets PG_TEST_RUN_LOCK_HELD for its children, so a child never
 * tries to re-acquire its parent's session lock and deadlock.
 */
export const PG_TEST_RUN_LOCK_ENV = "PG_TEST_RUN_LOCK_HELD";

export function pgTestRunLockKey(clusterSystemId: string): string {
  return `pids-test-run:${clusterSystemId}`;
}

export type PgTestRunLock = {
  key: string;
  inherited: boolean;
  release: () => Promise<void>;
};

export async function acquirePgTestRunLock(): Promise<PgTestRunLock> {
  if (process.env[PG_TEST_RUN_LOCK_ENV] === "1") {
    return { key: "inherited", inherited: true, release: async () => {} };
  }
  const clusterId = await assertPgTestClusterIdentity();
  const key = pgTestRunLockKey(clusterId);
  const client = new Client({ connectionString: approvedPgAdminUrl() });
  await client.connect();
  await client.query("SELECT pg_advisory_lock(hashtext($1))", [key]);
  process.env[PG_TEST_RUN_LOCK_ENV] = "1";
  let released = false;
  return {
    key,
    inherited: false,
    async release() {
      if (released) return;
      released = true;
      try {
        await client.query("SELECT pg_advisory_unlock(hashtext($1))", [key]);
      } finally {
        await client.end();
        delete process.env[PG_TEST_RUN_LOCK_ENV];
      }
    },
  };
}
