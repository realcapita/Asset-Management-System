import test from "node:test";
import assert from "node:assert/strict";
import { assertPostgresRuntimeConfig, postgresModeEnabled } from "../lib/db-mode.ts";

const ENV_KEYS = ["NODE_ENV", "PIDS_TEST_DB", "USE_POSTGRES", "DATABASE_URL", "PGHOST", "PGDATABASE", "PGUSER", "PGPASSWORD", "PGPORT"];

function withEnv(values: Record<string, string | undefined>, fn: () => void): void {
  const snapshot = new Map(ENV_KEYS.map((key) => [key, process.env[key]]));
  try {
    for (const key of ENV_KEYS) delete process.env[key];
    for (const [key, value] of Object.entries(values)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fn();
  } finally {
    for (const [key, value] of snapshot) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("PostgreSQL-only runtime accepts explicit PostgreSQL configuration", () => {
  withEnv({ NODE_ENV: "production", USE_POSTGRES: "true", DATABASE_URL: "postgresql://example.invalid/db" }, () => {
    assert.equal(postgresModeEnabled(), true);
  });
  withEnv({ NODE_ENV: "production", DATABASE_URL: "postgresql://example.invalid/db" }, () => {
    assert.equal(postgresModeEnabled(), true);
  });
  withEnv({ NODE_ENV: "development", PGHOST: "localhost", PGDATABASE: "db", PGUSER: "u" }, () => {
    assert.equal(postgresModeEnabled(), true);
  });
});

test("PostgreSQL-only runtime fails fast when PostgreSQL config is missing", () => {
  withEnv({ NODE_ENV: "production" }, () => {
    assert.throws(() => postgresModeEnabled(), /PostgreSQL configuration is required/i);
  });
  withEnv({ NODE_ENV: "test" }, () => {
    assert.throws(() => assertPostgresRuntimeConfig(), /PostgreSQL configuration is required/i);
  });
});

test("PIDS_TEST_DB is rejected because SQLite runtime is unsupported", () => {
  withEnv({ NODE_ENV: "test", PIDS_TEST_DB: "/tmp/pids.sqlite", DATABASE_URL: "postgresql://example.invalid/db" }, () => {
    assert.throws(() => postgresModeEnabled(), /PIDS_TEST_DB is no longer supported/i);
  });
});

test("USE_POSTGRES must be true when set", () => {
  withEnv({ NODE_ENV: "test", USE_POSTGRES: "false", DATABASE_URL: "postgresql://example.invalid/db" }, () => {
    assert.throws(() => postgresModeEnabled(), /USE_POSTGRES must be "true"/i);
  });
});
