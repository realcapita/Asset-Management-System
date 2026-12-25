import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { hashPassword, verifyPassword } from "../lib/password.ts";
import { DEFAULT_PERMS, normalizeDb, todayStr } from "../lib/inventory-ops.ts";
import {
  assertDisposableDatabaseName,
  disposableDatabaseUrl,
} from "../lib/pg-env.ts";
import { loadEnvFile } from "../lib/load-env.ts";
import { assertApprovedPgTestHost } from "../tests/test-target-guard.ts";

// Protected by owner policy. Never use this DB for scripted/manual test resets.
export const PROTECTED_MANUAL_TEST_DB = "real_capital_ims_manual_test";
export const PORT = 3100;

export function resolveManualTestDatabaseName({ required = false } = {}) {
  const requested = String(process.env.IMS_MANUAL_TEST_DB ?? "").trim();
  if (!requested) {
    if (required) {
      throw new Error(
        `Manual-test scripts refuse to run without IMS_MANUAL_TEST_DB. ` +
        `Set IMS_MANUAL_TEST_DB to an explicitly approved disposable PostgreSQL database name. ` +
        `${PROTECTED_MANUAL_TEST_DB} is protected and cannot be used.`,
      );
    }
    return "";
  }
  if (requested === PROTECTED_MANUAL_TEST_DB) {
    throw new Error(
      `Refusing protected manual-test database '${PROTECTED_MANUAL_TEST_DB}'. ` +
      `Use a separate explicitly approved disposable PostgreSQL database via IMS_MANUAL_TEST_DB.`,
    );
  }
  assertDisposableDatabaseName(requested);
  return requested;
}

export function requireManualTestDatabaseName() {
  return resolveManualTestDatabaseName({ required: true });
}

// Empty unless IMS_MANUAL_TEST_DB is explicitly set to an approved disposable DB.
export const DB_NAME = resolveManualTestDatabaseName();

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const LOCAL_BASE = path.join(
  process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
  "RealCapitalIMS",
  "manual-test",
);
export const UPLOAD_DIR = path.join(LOCAL_BASE, "uploads");
export const CREDENTIALS_FILE = path.join(LOCAL_BASE, "credentials.txt");

// The manual Super Admin uses the same professional identity model as a
// company-created account. These are local test identifiers, not secrets.
export const MANUAL_ADMIN_USERNAME = "owner";
export const MANUAL_ADMIN_EMAIL = "owner@realcapital.local";

const NEXT_BIN = path.join(ROOT, "node_modules", "next", "dist", "bin", "next");

export function manualDatabaseUrl() {
  const dbName = requireManualTestDatabaseName();
  const url = disposableDatabaseUrl(dbName);
  assertManualDatabaseUrl(url, dbName);
  return url;
}

/** Fail closed if a caller ever tries to point these helpers at another DB. */
export function assertManualDatabaseUrl(urlString, expectedDbName = requireManualTestDatabaseName()) {
  const dbName = expectedDbName || requireManualTestDatabaseName();
  let parsed;
  try {
    parsed = new URL(urlString);
  } catch {
    throw new Error("Refusing to use an invalid manual-test database URL.");
  }
  if (parsed.pathname !== `/${dbName}`) {
    throw new Error(`Refusing to use manual-test auth helpers against '${parsed.pathname}'.`);
  }
  // Rejects remote hosts, non-5432 ports, non-PostgreSQL schemes and pg query
  // overrides such as ?host= before any manual helper connects.
  assertApprovedPgTestHost(parsed);
  return urlString;
}

export function readCredentialField(credentialsFile, label) {
  if (!fs.existsSync(credentialsFile)) return "";
  const lines = fs.readFileSync(credentialsFile, "utf8").split(/\r?\n/);
  const line = lines.find((x) => x.trim().startsWith(`${label}:`));
  return line ? line.slice(line.indexOf(":") + 1).trim() : "";
}

export function restrictFile(target) {
  if (process.platform !== "win32") {
    fs.chmodSync(target, 0o600);
    return;
  }
  const user = process.env.USERNAME ? `${process.env.USERDOMAIN || "."}\\${process.env.USERNAME}` : null;
  if (!user) return;
  spawnSync("icacls", [target, "/inheritance:r", "/grant:r", `${user}:F`], { stdio: "ignore" });
}

export function writeCredentialFile(admin, password, credentialsFile = CREDENTIALS_FILE) {
  const contents = [
    "Real Capital IMS - isolated manual test environment",
    "",
    "Open: http://localhost:3100",
    `Database: ${requireManualTestDatabaseName()}`,
    `Upload storage: ${UPLOAD_DIR}`,
    "",
    "Test admin account",
    `  User ID: ${admin.id}`,
    `  Username: ${admin.username ?? MANUAL_ADMIN_USERNAME}`,
    `  Email: ${admin.email ?? MANUAL_ADMIN_EMAIL}`,
    `  Name: ${admin.name}`,
    "  Role: Super Admin",
    `  Password: ${password}`,
    "",
    "If this password stops working, run:",
    "  node --experimental-strip-types scripts/manual-test-recovery.mjs",
    "",
    "Generated locally. Do not commit, share, or copy this file into the repository.",
    "",
  ].join("\r\n");
  fs.mkdirSync(path.dirname(credentialsFile), { recursive: true });
  fs.writeFileSync(credentialsFile, contents, { encoding: "utf8", mode: 0o600 });
  restrictFile(credentialsFile);
}

function parseState(value) {
  if (value == null) return null;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return null;
    }
  }
  return typeof value === "object" ? value : null;
}

function makeAdmin(id = "u-1") {
  return {
    id,
    name: "MD / Super Admin",
    username: MANUAL_ADMIN_USERNAME,
    email: MANUAL_ADMIN_EMAIL,
    role: "Super Admin",
    employeeId: "",
    active: true,
    backupAccess: true,
    createdBy: "System",
    createdAt: todayStr(),
  };
}

/** Backfills a professional login identity without colliding with other users. */
function ensureAdminIdentity(admin, users) {
  let changed = false;
  const taken = new Set(
    users
      .filter((u) => u?.id !== admin.id)
      .flatMap((u) => [String(u?.username ?? "").toLowerCase(), String(u?.email ?? "").toLowerCase()])
      .filter(Boolean),
  );

  let username = String(admin.username ?? "").trim();
  if (!/^[A-Za-z0-9._-]{3,32}$/.test(username) || taken.has(username.toLowerCase())) {
    username = MANUAL_ADMIN_USERNAME;
    for (let suffix = 2; taken.has(username.toLowerCase()) && suffix < 100; suffix += 1) {
      username = `${MANUAL_ADMIN_USERNAME}${suffix}`;
    }
  }
  if (admin.username !== username) {
    admin.username = username;
    changed = true;
  }

  let email = String(admin.email ?? "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || taken.has(email.toLowerCase())) {
    email = MANUAL_ADMIN_EMAIL;
    for (let suffix = 2; taken.has(email.toLowerCase()) && suffix < 100; suffix += 1) {
      email = `owner${suffix}@realcapital.local`;
    }
  }
  if (admin.email !== email) {
    admin.email = email;
    changed = true;
  }
  return changed;
}

function chooseAdmin(state, preferredUserId) {
  const users = Array.isArray(state.users) ? state.users : [];
  state.users = users;
  const isSa = (u) => Boolean(u && typeof u === "object" && u.role === "Super Admin");
  const admin = users.find((u) => isSa(u) && u.id === preferredUserId && u.active === true)
    ?? users.find((u) => isSa(u) && u.active === true)
    ?? users.find(isSa);
  let changed = false;

  if (admin) {
    if (admin.active !== true) {
      admin.active = true;
      changed = true;
    }
    if (admin.backupAccess !== true) {
      admin.backupAccess = true;
      changed = true;
    }
    if (ensureAdminIdentity(admin, users)) changed = true;
    return { admin, users, changed };
  }

  const usedIds = new Set(users.map((u) => String(u?.id ?? "")));
  let id = "u-1";
  if (usedIds.has(id)) id = `u-manual-${Date.now().toString(36)}`;
  const created = makeAdmin(id);
  users.push(created);
  changed = true;
  return { admin: created, users, changed };
}

/**
 * Make sure the allowlisted manual-test DB has an active Super Admin in both
 * the app state JSON and the relational users table. No business data is
 * created: a brand-new state contains only the admin and empty collections.
 */
export async function ensureManualTestAdmin(pool, preferredUserId = "") {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Serialize bootstrap against a concurrent launcher/recovery process.
    await client.query("SELECT pg_advisory_xact_lock(735193)");
    const found = await client.query("SELECT json, version FROM app_state WHERE id = 1");
    const isNew = found.rowCount === 0;
    const state = isNew
      ? normalizeDb({ users: [makeAdmin()], perms: DEFAULT_PERMS, products: [], ledger: [] })
      : parseState(found.rows[0]?.json);
    if (!state) throw new Error("Manual test app state is unreadable. Nothing was changed.");

    const { admin, users, changed } = chooseAdmin(state, preferredUserId);
    if (!admin?.id) throw new Error("Manual test Super Admin could not be determined.");
    if (!state.perms || typeof state.perms !== "object") state.perms = { ...DEFAULT_PERMS };

    if (isNew || changed) {
      const json = JSON.stringify(state);
      if (isNew) {
        await client.query(
          "INSERT INTO app_state (id, json, version, updated_at) VALUES (1, $1::jsonb, 1, NOW())",
          [json],
        );
      } else {
        await client.query(
          "UPDATE app_state SET json = $1::jsonb, version = version + 1, updated_at = NOW() WHERE id = 1",
          [json],
        );
      }
    }

    // credentials.user_id has an FK to users(id), so every state user must
    // exist in the relational table before a credential can be written.
    for (const user of users) {
      const id = String(user?.id ?? "");
      if (!id) continue;
      await client.query(
        `INSERT INTO users (id, name, role, employee_id, active, backup_access, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
        [
          id,
          String(user.name ?? ""),
          String(user.role ?? "Receptionist"),
          user.employeeId == null ? null : String(user.employeeId),
          user.active === true,
          user.backupAccess === true,
          String(user.createdBy ?? "System"),
          String(user.createdAt ?? new Date().toISOString()),
        ],
      );
    }
    await client.query(
      `UPDATE users SET name=$2, role='Super Admin', active=true, backup_access=true WHERE id=$1`,
      [admin.id, String(admin.name ?? "MD / Super Admin")],
    );
    for (const permission of DEFAULT_PERMS["Super Admin"]) {
      await client.query(
        "INSERT INTO role_permissions (role, permission) VALUES ('Super Admin', $1) ON CONFLICT DO NOTHING",
        [permission],
      );
    }

    await client.query("COMMIT");
    return admin;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {}
    throw error;
  } finally {
    client.release();
  }
}

/**
 * The credential file is the owner-facing source of truth. Never trust a file
 * that merely names an existing user: verify its password against the actual
 * manual-test credentials row, and rotate safely when it is stale/missing.
 */
export async function ensureManualTestCredential(
  pool,
  admin,
  { forceRotate = false, credentialsFile = CREDENTIALS_FILE } = {},
) {
  if (!admin?.id) throw new Error("No manual-test Super Admin was supplied.");
  const fileDb = readCredentialField(credentialsFile, "Database");
  const fileUser = readCredentialField(credentialsFile, "User ID");
  const fileUsername = readCredentialField(credentialsFile, "Username");
  const fileEmail = readCredentialField(credentialsFile, "Email");
  const filePassword = readCredentialField(credentialsFile, "Password");
  const identifier = String(admin.username ?? MANUAL_ADMIN_USERNAME);

  const stored = await pool.query("SELECT password_hash FROM credentials WHERE user_id = $1", [admin.id]);
  const storedHash = stored.rows[0]?.password_hash;
  const expectedDb = requireManualTestDatabaseName();
  const fileLooksValid = fileDb === expectedDb
    && fileUser === admin.id
    && filePassword.length > 0
    && verifyPassword(filePassword, storedHash ?? "");

  if (fileLooksValid && !forceRotate) {
    // Keep an existing password, but refresh the file when it predates the
    // professional-login fields. The password is never printed or regenerated.
    if (fileUsername !== identifier || fileEmail !== admin.email) {
      writeCredentialFile(admin, filePassword, credentialsFile);
    }
    return { rotated: false, userId: admin.id, identifier, password: filePassword };
  }

  const password = crypto.randomBytes(24).toString("hex");
  const hash = hashPassword(password);
  await pool.query(
    `INSERT INTO credentials (user_id, password_hash) VALUES ($1, $2)
     ON CONFLICT (user_id) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
    [admin.id, hash],
  );

  // Fail closed: the new file is only written after re-reading the DB hash.
  const check = await pool.query("SELECT password_hash FROM credentials WHERE user_id = $1", [admin.id]);
  if (!verifyPassword(password, check.rows[0]?.password_hash ?? "")) {
    throw new Error("Manual test password could not be verified in the target database. Nothing else was changed.");
  }

  writeCredentialFile(admin, password, credentialsFile);
  return { rotated: true, userId: admin.id, identifier, password };
}

export async function assertPortFree(port) {
  await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", (error) => {
      if (error.code === "EADDRINUSE") {
        reject(new Error(
          `Port ${port} is already in use. A previous launcher may still be running. ` +
          `Stop it (close its terminal or press Ctrl+C there) before starting again.`,
        ));
      } else {
        reject(error);
      }
    });
    server.once("listening", () => server.close(() => resolve()));
    server.listen(port, "127.0.0.1");
  });
}

export async function findFreePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  await new Promise((resolve) => server.close(resolve));
  if (!port) throw new Error("Could not reserve a temporary verification port.");
  return port;
}

export function spawnManualApp({ port, databaseUrl, uploadDir }) {
  const dbName = requireManualTestDatabaseName();
  assertManualDatabaseUrl(databaseUrl, dbName);
  if (!fs.existsSync(NEXT_BIN)) {
    throw new Error("Next.js build is missing. Run npm run build first.");
  }
  fs.mkdirSync(uploadDir, { recursive: true });
  return spawn(process.execPath, [NEXT_BIN, "start", "-p", String(port)], {
    cwd: ROOT,
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      USE_POSTGRES: "true",
      PGDATABASE: dbName,
      IMS_UPLOAD_DIR: uploadDir,
      PORT: String(port),
    },
    stdio: "ignore",
  });
}

export async function stopManualApp(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    child.kill("SIGTERM");
  }
  const exited = once(child, "exit");
  await Promise.race([
    exited,
    sleep(5000).then(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    }),
  ]);
}

export async function waitForManualApp(baseUrl, child, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error("The manual-test app exited before it became ready.");
    }
    try {
      const response = await fetch(`${baseUrl}/api/auth/session`, {
        signal: AbortSignal.timeout(1000),
      });
      if (response.ok) return;
    } catch {}
    await sleep(500);
  }
  throw new Error("The manual-test app did not become ready in time.");
}

export async function postManualLogin(baseUrl, identifier, password, expectedUserId = "") {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: baseUrl },
    body: JSON.stringify({ identifier: String(identifier ?? ""), password }),
    signal: AbortSignal.timeout(10000),
  });
  let body = {};
  try {
    body = await response.json();
  } catch {}
  return {
    ok: response.ok && (!expectedUserId || body?.user?.id === expectedUserId),
    status: response.status,
    user: body?.user ?? null,
    error: typeof body?.error === "string" ? body.error : "",
  };
}

export async function verifyManualLogin({
  port,
  databaseUrl,
  uploadDir,
  identifier,
  userId,
  password,
}) {
  const child = spawnManualApp({ port, databaseUrl, uploadDir });
  try {
    const baseUrl = `http://localhost:${port}`;
    await waitForManualApp(baseUrl, child);
    const result = await postManualLogin(baseUrl, identifier ?? userId, password, userId ?? "");
    if (!result.ok) {
      const detail = result.error ? `: ${result.error}` : "";
      throw new Error(`Manual login verification failed (HTTP ${result.status})${detail}. Run scripts/manual-test-recovery.mjs.`);
    }
    return result;
  } finally {
    await stopManualApp(child);
  }
}

export function loadManualEnv() {
  loadEnvFile(path.join(ROOT, ".env"));
}
