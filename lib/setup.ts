import { validateState } from "./validate-state.ts";
import type { AsyncSetupLimiter, SetupLimiter } from "./setup-limit.ts";
import { normalizeAccountIdentity, type AccountIdentity } from "./account-identity.ts";
import { DEFAULT_PERMS, makeId, normalizeDb, todayStr } from "./inventory-ops.ts";
import { GROUP_COMPANIES } from "./org-rules.ts";

/**
 * Shared setup / admin-recovery service.
 *
 * ONE execution path for setup, used exclusively by POST /api/auth/setup
 * (via the injectable handler in lib/setup-route.ts). The legacy
 * POST /api/db?action=setup branch was removed in Phase 2.5; no route
 * duplicates Cases A/B/C/D.
 *
 * Expensive scrypt work (verify + hash) happens OUTSIDE any database write
 * transaction. The write transaction is short: it re-reads the snapshot,
 * compares it against the pre-transaction snapshot (TOCTOU guard), and
 * performs the atomic writes.
 *
 * Cases:
 *  A — no app_state row AND zero credentials: genuine first-time setup.
 *      Insert state at version 1 + the initial SA credential atomically.
 *  B — row with json === "" AND zero credentials: the authorized-clear
 *      marker written by the Super-Admin clear workflow. Update the existing
 *      row (version = previous + 1) + create the credential atomically.
 *  C — valid persisted state with exactly one active SA: authenticate against
 *      that SA's exact credential. Login only: no state write, no version
 *      change, no new credential.
 *  D — anything else (damaged state, malformed JSON, SA-count mismatch,
 *      missing/malformed credential, or credentials present with no valid
 *      state): FAIL CLOSED. No trusted historical admin identity exists in
 *      this project, so recovery is always a controlled 409 requiring the
 *      operator. No promotion, no credential iteration, no client-supplied
 *      identity, no destructive replacement.
 *
 * The route (not this module) calls limiter.check() exactly once per request.
 * limiter.failure() is called ONLY for a verified wrong password.
 */

export const SETUP_STATE_MAX_BYTES = 64 * 1024; // conservative: seedDb() is ~5.3 KB

export type SetupLogEntry = {
  level: "info" | "warn" | "error";
  event:
    | "setup_success"
    | "setup_recovery_required"
    | "setup_session_failed"
    | "rate_limit_exceeded"
    | "limiter_unavailable"
    | "setup_request_failed"
    | "setup_closed"
    | "setup_code_not_configured"
    | "setup_code_wrong";
  adminId?: string;
  branch?: "created" | "login";
  reason?: string;
  key?: string;
};
export type SetupLogger = (entry: SetupLogEntry) => void;

export type SetupBody = {
  companyName?: unknown;
  fullName?: unknown;
  username?: unknown;
  email?: unknown;
  password?: unknown;
  /** Legacy recovery-only field. Never used to create a new workspace. */
  state?: unknown;
};

export type SetupReply = { status: number; body: Record<string, unknown> };
export type PreparedSetup = { identity: AccountIdentity; id: string; str: string };
export type PreparedSetupResult = { ok: true; value: PreparedSetup } | { ok: false; error: string };



/**
 * True when the persisted app_state JSON has at least one active user.
 *
 * Setup-status detection uses this so that a database whose app_state row
 * exists but has no active users (e.g. a migrated database that only has the
 * migration's FK-synthesized users in the `users` table) still reports
 * "setup needed": the authoritative application user registry is
 * app_state.json.users, not the users table.
 */
export function stateHasActiveUsers(stateJson: unknown): boolean {
  try {
    const parsed = typeof stateJson === "string" ? JSON.parse(stateJson) : stateJson;
    const users = (parsed as { users?: unknown })?.users;
    if (!Array.isArray(users)) return false;
    return users.some(
      (u) => typeof u === "object" && u !== null && (u as { active?: unknown }).active === true,
    );
  } catch {
    return false;
  }
}

/**
 * Builds the first-run workspace from owner-supplied identity fields only.
 * The client's `state` field is deliberately ignored: an unauthenticated
 * caller must never choose the Super Admin id, roles, permissions or seed data.
 * The workspace starts with the group's companies only — no sample users,
 * products or transactions.
 */
export function prepareCompanySetup(body: SetupBody | null): PreparedSetupResult {
  const identityResult = normalizeAccountIdentity(body);
  if (!identityResult.ok) return identityResult;
  const identity = identityResult.value;
  const id = makeId("u");
  const now = todayStr();
  const admin = {
    id,
    name: identity.fullName,
    username: identity.username,
    email: identity.email,
    role: "Super Admin" as const,
    employeeId: "",
    active: true,
    backupAccess: true,
    createdBy: "System",
    createdAt: now,
  };
  const state = normalizeDb({
    users: [admin],
    perms: DEFAULT_PERMS,
    // The group's companies are ready from the start; the admin can edit them later.
    companies: GROUP_COMPANIES.map((c) => ({
      id: makeId("c"), name: c.name, code: c.code, type: c.type, officeCategory: "Office" as const,
      location: "", address: "", phone: "", email: "", manager: "", status: "Active" as const, logo: "",
      designations: [...c.designations], createdAt: now, updatedAt: now,
    })),
    departments: [],
    employees: [],
    vendors: [],
    products: [],
    receipts: [],
    issues: [],
    returns: [],
    adjustments: [],
    damages: [],
    assets: [],
    ledger: [],
    approvals: [],
    audit: [],
    counters: {},
    settings: { companyName: identity.companyName },
  });
  if (!state || !validateState(state).ok) return { ok: false, error: "Invalid initial data." };
  return { ok: true, value: { identity, id, str: JSON.stringify(state) } };
}

/** Backward-compatible helper used by the PostgreSQL setup adapter. */
export function parseAndValidateSetupBody(body: SetupBody | null): { id: string; str: string } | null {
  const prepared = prepareCompanySetup(body);
  return prepared.ok ? { id: prepared.value.id, str: prepared.value.str } : null;
}

/**
 * Legacy SQLite setup path removed. PostgreSQL-only runtime uses
 * `runPostgresSetup` in `lib/db-pg.ts` through `handleSetupRequest`.
 */
export async function runSetup(
  _db: unknown,
  _limiter: SetupLimiter | AsyncSetupLimiter,
  _log: SetupLogger,
  _startSessionFn: (userId: string) => Promise<void>,
  _body: SetupBody | null,
  _clientKey: string,
): Promise<SetupReply> {
  void _db;
  void _limiter;
  void _log;
  void _startSessionFn;
  void _body;
  void _clientKey;
  return { status: 503, body: { error: "SQLite setup path is no longer supported. Configure PostgreSQL." } };
}
