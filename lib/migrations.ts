/**
 * Minimal versioned PostgreSQL schema migration ledger.
 *
 * The existing CREATE TABLE IF NOT EXISTS schema is retained as the baseline.
 * This ledger records which ordered migrations have been applied, refuses to
 * rerun or rename an applied version, and verifies required tables before
 * marking a migration complete. Callers run this inside a PostgreSQL transaction
 * after acquiring the advisory lock.
 */

export type Migration = {
  version: number;
  name: string;
  /** Tables that must exist before this migration is recorded. */
  requiredTables: readonly string[];
  /** Additional PostgreSQL-only tables required by this migration. */
  pgRequiredTables?: readonly string[];
  /** Forward-only PostgreSQL statements. Empty for the existing baseline schema. */
  pg: readonly string[];
};

export const MIGRATIONS: readonly Migration[] = [
  {
    version: 1,
    name: "baseline_schema",
    requiredTables: [
      "app_state",
      "credentials",
      "sessions",
      "products",
      "receipts",
      "issues",
      "uploaded_files",
      "settings",
      "setup_limits",
    ],
    pgRequiredTables: ["users"],
    pg: [],
  },
];

function orderedMigrations(): Migration[] {
  const seen = new Set<number>();
  const ordered = [...MIGRATIONS].sort((a, b) => a.version - b.version);
  for (const migration of ordered) {
    if (!Number.isInteger(migration.version) || migration.version <= 0) {
      throw new Error(`Invalid migration version: ${migration.version}`);
    }
    if (seen.has(migration.version)) {
      throw new Error(`Duplicate migration version: ${migration.version}`);
    }
    seen.add(migration.version);
  }
  return ordered;
}

export const CURRENT_SCHEMA_VERSION = Math.max(...orderedMigrations().map((m) => m.version));

type AppliedMigration = { version: number; name: string };

function assertNoVersionConflict(
  applied: Map<number, string>,
  migration: Migration,
): void {
  const recordedName = applied.get(migration.version);
  if (recordedName !== undefined && recordedName !== migration.name) {
    throw new Error(
      `Migration ${migration.version} is already recorded as "${recordedName}" but the code declares "${migration.name}".`,
    );
  }
  for (const [version, name] of applied) {
    if (version <= CURRENT_SCHEMA_VERSION && !orderedMigrations().some((m) => m.version === version && m.name === name)) {
      throw new Error(`Unknown recorded migration ${version}: "${name}".`);
    }
  }
}

/** Run inside a PostgreSQL transaction after the advisory lock is held. */

/** Run inside a PostgreSQL transaction after the advisory lock is held. */
export async function runPgMigrations(client: import("pg").PoolClient): Promise<void> {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  const result = await client.query<AppliedMigration>(
    "SELECT version, name FROM schema_migrations ORDER BY version",
  );
  const applied = new Map(result.rows.map((row) => [Number(row.version), String(row.name)]));

  for (const migration of orderedMigrations()) {
    assertNoVersionConflict(applied, migration);
    if (applied.has(migration.version)) continue;

    const tables = await client.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = current_schema() AND table_name = ANY($1::text[])`,
      [[...migration.requiredTables, ...(migration.pgRequiredTables ?? [])]],
    );
    const existing = new Set(tables.rows.map((row) => String(row.table_name)));
    const missing = [...migration.requiredTables, ...(migration.pgRequiredTables ?? [])].filter(
      (table) => !existing.has(table),
    );
    if (missing.length > 0) {
      throw new Error(`Migration ${migration.version} cannot be recorded; missing tables: ${missing.join(", ")}`);
    }
    for (const statement of migration.pg) await client.query(statement);
    await client.query(
      `INSERT INTO schema_migrations (version, name, applied_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (version) DO NOTHING`,
      [migration.version, migration.name],
    );
  }
}
