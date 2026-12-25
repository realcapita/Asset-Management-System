/**
 * PostgreSQL-only runtime selector.
 *
 * The application no longer supports SQLite runtime, fallback, or test-isolation
 * overrides. Configuration errors fail fast with actionable messages.
 */
export function assertPostgresRuntimeConfig(env: NodeJS.ProcessEnv = process.env): void {
  if (env.PIDS_TEST_DB) {
    throw new Error(
      "PIDS_TEST_DB is no longer supported. The application is PostgreSQL-only. Configure DATABASE_URL (or PG* variables) to point at an approved PostgreSQL database.",
    );
  }
  if (env.USE_POSTGRES && env.USE_POSTGRES !== "true") {
    throw new Error(
      `USE_POSTGRES must be "true" when set. Received "${env.USE_POSTGRES}". Remove it or set USE_POSTGRES=true and configure DATABASE_URL/PG* variables.`,
    );
  }
  const hasDbUrl = Boolean(env.DATABASE_URL?.trim());
  const hasPgParts = Boolean(env.PGHOST || env.PGDATABASE || env.PGUSER || env.PGPASSWORD || env.PGPORT);
  if (!hasDbUrl && !hasPgParts) {
    throw new Error(
      "PostgreSQL configuration is required. Set DATABASE_URL, or set PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD. SQLite runtime is no longer supported.",
    );
  }
}

export function postgresModeEnabled(): boolean {
  assertPostgresRuntimeConfig(process.env);
  return true;
}
