import { before, test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { configurePgTestTarget, ensureDisposableDatabase } from "./pg-test-target.ts";
import { hashPassword } from "../lib/password.ts";

/* PG business workflow verification against disposable scratch database
 * Uses rcims_ho_e2e_verify (allowlisted) + isolated temp upload dir.
 * Never touches protected databases or original data. */

const SCRATCH_DB = "rcims_ho_e2e_verify";
configurePgTestTarget(SCRATCH_DB);

const UPLOAD_DIR = path.join(os.tmpdir(), `ims-pg-verify-${Date.now()}`);
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
process.env.IMS_UPLOAD_DIR = UPLOAD_DIR;

before(async () => {
  await ensureDisposableDatabase(SCRATCH_DB);
});

const {
  initializeSchema,
  query,
  queryOne,
  transaction,
  saveState,
  loadState,
  setPassword: pgSetPassword,
  verifyPassword,
  startSession,
  endSession,
  readUsers,
  restoreUploadedFileMetadata,
} = await import("../lib/db-pg.ts");

test("PG business workflow: schema initialization", async () => {
  await initializeSchema();
  const tables = await query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename");
  assert.ok(tables.rows.length > 0, "Schema tables created");
  const expected = ["app_state", "users", "credentials", "sessions", "counters", "uploaded_files"];
  for (const t of expected) {
    assert.ok(tables.rows.some((r) => r.tablename === t), `Table ${t} exists`);
  }
});

test("PG business workflow: state persistence with CAS", async () => {
  // Clear any leftover app_state from prior test runs on this scratch DB
  await query("DELETE FROM app_state WHERE id = 1");

  const seedState = { users: [], products: [], vendors: [], receipts: [], issues: [], returns: [], damages: [], adjustments: [], assets: [], employees: [], ledger: [], audit: [], approvals: [], counters: {}, setup_limits: {}, attachments: {} };

  const save1 = await saveState(JSON.stringify(seedState), null);
  assert.equal(save1.ok, true, "Initial state save succeeds");
  assert.equal(save1.version, 1, "Initial version is 1");

  const loaded = await loadState();
  assert.ok(loaded !== null, "State loads back");
  assert.equal(loaded.version, 1, "Loaded version is 1");

  // First save with matching version (1) succeeds, bumps to 2
  const saveV1 = await saveState(JSON.stringify({ ...seedState, users: [{ id: "u-1", name: "Test" }] }), 1);
  assert.equal(saveV1.ok, true, "Version 1 CAS accepted");
  assert.equal(saveV1.version, 2, "Version bumped to 2");

  // CAS conflict: stale version (1) rejected, current is 2
  const saveStale = await saveState(JSON.stringify({ ...seedState, users: [{ id: "u-1", name: "Test2" }] }), 1);
  assert.equal(saveStale.ok, false, "Stale version CAS rejected");
  assert.equal(saveStale.version, 2, "Conflict returns current version");

  // CAS success: matching version (2) accepted, bumps to 3
  const saveV2 = await saveState(JSON.stringify({ ...seedState, users: [{ id: "u-1", name: "Test2" }] }), 2);
  assert.equal(saveV2.ok, true, "Version 2 CAS succeeds");
  assert.equal(saveV2.version, 3, "Version bumped to 3");
});

test("PG business workflow: authentication and sessions", async () => {
  // Insert user first (credentials table has FK to users)
  await query("INSERT INTO users (id, name, role, active, backup_access, created_by, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING", ["admin-1", "Admin", "Super Admin", true, false, "System", new Date().toISOString()]);

  const hash = hashPassword("SecurePass123!");
  await pgSetPassword("admin-1", hash);
  assert.equal(await verifyPassword("admin-1", "SecurePass123!"), true, "Password verification succeeds");
  assert.equal(await verifyPassword("admin-1", "WrongPass!"), false, "Wrong password rejected");

  const token = await startSession("admin-1");
  assert.ok(typeof token === "string" && token.length > 0, "Session token created");
  await endSession(token);
});

test("PG business workflow: counters and transactions", async () => {
  await query("INSERT INTO counters (prefix, value) VALUES ('wf_test', 0) ON CONFLICT (prefix) DO UPDATE SET value = 0");
  await query("UPDATE counters SET value = value + 1 WHERE prefix = 'wf_test'");
  const counter = await queryOne<{ value: number }>("SELECT value FROM counters WHERE prefix = 'wf_test'");
  assert.equal(counter?.value, 1, "Counter increment works");

  // Transaction rollback
  await transaction(async (client) => {
    await client.query("INSERT INTO counters (prefix, value) VALUES ('wf_tx', 42) ON CONFLICT (prefix) DO UPDATE SET value = 42");
    throw new Error("forced rollback");
  }).catch(() => {});
  const txRow = await queryOne<{ value: number }>("SELECT value FROM counters WHERE prefix = 'wf_tx'");
  assert.ok(txRow === null || txRow.value !== 42, "Transaction rollback works");

  // Concurrent increments
  await query("INSERT INTO counters (prefix, value) VALUES ('wf_conc', 0) ON CONFLICT (prefix) DO UPDATE SET value = 0");
  await Promise.all(Array.from({ length: 10 }, () =>
    query("UPDATE counters SET value = value + 1 WHERE prefix = 'wf_conc'")
  ));
  const concRow = await queryOne<{ value: number }>("SELECT value FROM counters WHERE prefix = 'wf_conc'");
  assert.equal(concRow?.value, 10, "Concurrent counter increments are consistent");
});

test("PG business workflow: readUsers", async () => {
  const users = await readUsers();
  assert.ok(Array.isArray(users), "readUsers returns array");
});

test("PG business workflow: attachment metadata restore", async () => {
  await restoreUploadedFileMetadata({
    id: "wf-attach-1",
    originalName: "test.pdf",
    storedName: "wf-attach-1.pdf",
    mimeType: "application/pdf",
    size: 100,
    uploadedBy: "admin-1",
    uploadedAt: new Date().toISOString(),
    receiptId: null,
  });
  const got = await queryOne<{ original_name: string; mime_type: string; size: number }>("SELECT original_name, mime_type, size FROM uploaded_files WHERE id = $1", ["wf-attach-1"]);
  assert.ok(got !== null, "Attachment metadata row exists");
  assert.equal(got?.original_name, "test.pdf", "Attachment metadata persisted correctly");
  assert.equal(got?.mime_type, "application/pdf", "MIME type persisted correctly");
  assert.equal(Number(got?.size), 100, "Size persisted correctly");
});

after(async () => {
  // Cleanup test data from scratch DB
  try {
    await query("DELETE FROM counters WHERE prefix IN ('wf_test', 'wf_tx', 'wf_conc')");
    await query("DELETE FROM uploaded_files WHERE id = 'wf-attach-1'");
    await query("DELETE FROM credentials WHERE user_id = 'admin-1'");
    await query("DELETE FROM users WHERE id = 'admin-1'");
  } catch {}
  try {
    fs.rmSync(UPLOAD_DIR, { recursive: true, force: true });
  } catch {}
});
