import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { setupPgHarness, type PgHarness } from "./pg-harness.ts";

// PostgreSQL-compatible restoration of the deleted schema/migration assertions.
// These exercise real PostgreSQL constraints on a disposable scratch database;
// no SQLite engine, external file or protected database is involved.

const DB = "rcims_ho_integration_test";
let harness: PgHarness;
let pg: typeof import("../lib/db-pg.ts");

async function codeOf(sql: string, params: unknown[] = []): Promise<string | undefined> {
  try {
    await pg.query(sql, params);
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

before(async () => {
  harness = await setupPgHarness(DB);
  pg = await import("../lib/db-pg.ts");
});

after(async () => {
  await harness?.cleanup();
});

test("PostgreSQL schema enforces the documented role allowlist", async () => {
  const code = await codeOf(
    "INSERT INTO users (id, name, role, created_by) VALUES ($1, $2, $3, $4)",
    ["bad-role", "Bad Role", "Hacker", "test"],
  );
  assert.equal(code, "23514", "an unknown role must violate a PostgreSQL CHECK constraint");
});

test("PostgreSQL schema refuses credentials without an application user row", async () => {
  const code = await codeOf(
    "INSERT INTO credentials (user_id, password_hash) VALUES ($1, $2)",
    ["missing-user", "hash"],
  );
  assert.equal(code, "23503", "credentials.user_id must reference users(id)");
});

test("PostgreSQL schema refuses negative uploaded-file sizes", async () => {
  await pg.query("INSERT INTO users (id, name, role, created_by) VALUES ('upload-owner', 'Owner', 'Receptionist', 'test')");
  try {
    const code = await codeOf(
      `INSERT INTO uploaded_files (id, original_name, stored_name, mime_type, size, uploaded_by)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      ["bad-size", "a.png", "stored-bad-size.png", "image/png", -1, "upload-owner"],
    );
    assert.equal(code, "23514", "uploaded_files.size must satisfy its CHECK constraint");
  } finally {
    await pg.query("DELETE FROM users WHERE id = 'upload-owner'");
  }
});

test("PostgreSQL schema keeps generated stored file names unique", async () => {
  await pg.query("INSERT INTO users (id, name, role, created_by) VALUES ('unique-owner', 'Owner', 'Receptionist', 'test')");
  const storedName = "550e8400-e29b-41d4-a716-446655440000.pdf";
  try {
    const insert = `INSERT INTO uploaded_files (id, original_name, stored_name, mime_type, size, uploaded_by)
                    VALUES ($1, $2, $3, $4, $5, $6)`;
    assert.equal(await codeOf(insert, ["unique-1", "a.pdf", storedName, "application/pdf", 1, "unique-owner"]), undefined);
    assert.equal(
      await codeOf(insert, ["unique-2", "b.pdf", storedName, "application/pdf", 1, "unique-owner"]),
      "23505",
      "stored_name must be unique",
    );
  } finally {
    await pg.query("DELETE FROM uploaded_files WHERE id = 'unique-1'");
    await pg.query("DELETE FROM users WHERE id = 'unique-owner'");
  }
});
