import { existsSync, readFileSync, realpathSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeDb } from "../lib/inventory-ops.ts";
import { loadEnvFile } from "../lib/load-env.ts";
import { assertDisposableDatabaseName } from "../lib/pg-env.ts";

loadEnvFile();

/**
 * Scratch-only restore helper. It refuses to run unless the operator has
 * explicitly approved a disposable PostgreSQL target and supplied a backup
 * file from disposable temp storage. It never uses a hardcoded company backup
 * path or a hardcoded administrator password.
 */
const approval = process.env.RESTORE_TO_SCRATCH_APPROVED;
if (approval !== "1") {
  throw new Error("Refusing scratch restore: set RESTORE_TO_SCRATCH_APPROVED=1 for an explicitly approved disposable target.");
}

const target = (process.env.IMS_RESTORE_TARGET_DB ?? "").trim();
assertDisposableDatabaseName(target);

const password = process.env.IMS_RESTORE_ADMIN_PASSWORD;
if (!password) {
  throw new Error("Refusing scratch restore: IMS_RESTORE_ADMIN_PASSWORD is required (do not hardcode passwords).");
}

const backupArg = process.argv[2];
if (!backupArg) {
  throw new Error("Refusing scratch restore: an explicit backup file path is required.");
}

function assertDisposableBackupPath(value: string): string {
  const resolved = path.resolve(value);
  if (!existsSync(resolved)) throw new Error("Refusing scratch restore: backup file does not exist.");
  const real = realpathSync(resolved);
  const tmp = realpathSync(os.tmpdir());
  const rel = path.relative(tmp, real);
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error("Refusing scratch restore: backup must be inside disposable temp storage.");
  }
  return real;
}

const backupPath = assertDisposableBackupPath(backupArg);
const BASE = process.env.IMS_RESTORE_BASE_URL ?? "http://localhost:3000";

const rawText = readFileSync(backupPath, "utf8");
const raw = JSON.parse(rawText) as { _attachments?: { files?: unknown[] } };
const restored = normalizeDb(rawText);
if (!restored) throw new Error("backup not a valid PIDS backup");
console.log("scratch target:", target);
console.log("backup parsed: vendors=", restored.vendors.length, "users=", restored.users.length);

const jar = new Map<string, string>();
function withCookies(res: Response): void {
  for (const c of res.headers.getSetCookie?.() ?? []) {
    const [pair] = c.split(";");
    const eq = pair.indexOf("=");
    if (eq > 0) jar.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
  }
}
const cookie = () => [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");

const login = await fetch(`${BASE}/api/auth/login`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ userId: "u-1", password }),
});
withCookies(login);
console.log("login:", login.status);
if (!login.ok) {
  console.error(await login.text());
  process.exit(1);
}

const restoreRes = await fetch(`${BASE}/api/db?action=restore`, {
  method: "POST",
  headers: { "content-type": "application/json", cookie: cookie() },
  body: JSON.stringify({
    state: JSON.stringify(restored),
    attachments: raw._attachments?.files ?? [],
  }),
});
console.log("restore status:", restoreRes.status);
const restoreBody = await restoreRes.text();
console.log("restore body:", restoreBody.slice(0, 200));

const verifyRes = await fetch(`${BASE}/api/db`, { cache: "no-store", headers: { cookie: cookie() } });
const verify = await verifyRes.json() as { state?: string; version?: number };
const vDb = normalizeDb(verify.state ?? "");
console.log("verify status:", verifyRes.status, "version:", verify.version);
if (!vDb) {
  console.error("RECOVERY FAILED - restored state is not a valid PIDS backup");
  process.exit(1);
}
console.log("RECOVERY OK");
