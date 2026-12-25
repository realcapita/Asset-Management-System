import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { loadState, readUsers, saveState } from "../../../../lib/db-runtime";
import {
  changeOwnPassword,
  checkLoginLock,
  checkPasswordChangeLock,
  checkPasswordPolicy,
  clearLoginFailures,
  clearPasswordChangeFailures,
  endSession,
  readCredentialState,
  recordLoginFailure,
  recordPasswordChangeFailure,
  resolveUserByIdentifier,
  revokeUserSessions,
  sessionUser,
  setPassword,
  startSession,
  verifyPassword,
} from "../../../../lib/auth";
import { handleSetupRequest } from "../../../../lib/setup-route";
import { stateHasActiveUsers, type SetupLogger } from "../../../../lib/setup";
import { REQUEST_BODY_LIMITS, readJsonBody, requestOriginIsTrusted } from "../../../../lib/request-guard";
import { validateState } from "../../../../lib/validate-state";
import {
  applyManagedUserPatch,
  assertLastActiveSuperAdmin,
  assertManagedIdentityUnique,
  buildManagedUser,
  canManageRole,
  validateManagedAccountInput,
  validateManagedIdentityFields,
  type ManagedAccountPatch,
} from "../../../../lib/account-management";

type RouteCtx = { params: Promise<{ action: string }> };

const reply = (data: unknown, status = 200) => NextResponse.json(data, { status });

type StateShape = {
  users: Record<string, unknown>[];
  audit: Record<string, unknown>[];
  [key: string]: unknown;
};

function parseState(json: string): StateShape | null {
  try {
    const parsed = JSON.parse(json) as StateShape;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    if (!Array.isArray(parsed.users) || !Array.isArray(parsed.audit)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function appendAccountAudit(
  state: StateShape,
  actor: { id: string; name: string; role: string },
  action: string,
  detail: string,
): void {
  state.audit = [
    ...state.audit,
    {
      id: crypto.randomUUID(),
      at: new Date().toISOString(),
      userId: actor.id,
      userName: actor.name,
      role: actor.role,
      module: "Users",
      action,
      detail,
    },
  ];
}

// Structured setup log. The raw client key is intentionally dropped — logs must
// never carry client identifiers, passwords, hashes or tokens.
const setupLog: SetupLogger = (entry) => {
  const safe: Record<string, unknown> = {
    level: entry.level,
    event: entry.event,
    reason: entry.reason,
    adminId: entry.adminId,
    branch: entry.branch,
  };
  console.error(JSON.stringify(safe));
};

export async function GET(_req: Request, { params }: RouteCtx) {
  const { action } = await params;

  if (action === "session") {
    // A temporary-password session can read only its own challenge state. All
    // normal endpoints call sessionUser() and therefore fail closed.
    const bearer = await sessionUser({ allowPasswordChange: true });
    const credential = bearer ? await readCredentialState(bearer.id) : null;
    const state = await loadState();
    return reply({
      user: bearer ? { id: bearer.id, name: bearer.name, role: bearer.role } : null,
      passwordChangeRequired: credential?.mustChange === true,
      // PostgreSQL-only: setup is needed when there is no app state or no active
      // user in app_state.json.users (migrated/empty registries included).
      setupNeeded: !state || !stateHasActiveUsers(state.json),
    });
  }

  // Public account enumeration is intentionally removed. Login uses an owner-
  // chosen username or email; internal user ids are never listed pre-auth.
  return reply({ error: "Not found." }, 404);
}

export async function POST(req: Request, { params }: RouteCtx) {
  const { action } = await params;

  /* ---- first run: create the database and the Super Admin password ---- */
  // The setup action dispatches to the injectable handler FIRST so the
  // limiter runs before any body work, its 64 KB streaming cap is enforced,
  // and the legacy parsing never sees oversized or non-JSON bodies. The
  // same-origin gate runs before dispatch so a cross-site request never
  // reaches the limiter at all.
  if (action === "setup") {
    if (!requestOriginIsTrusted(req)) {
      return reply({ error: "Cross-origin request rejected." }, 403);
    }
    const pg = await import("../../../../lib/db-pg.ts");
    await pg.initializeSchema();
    const limiter = await pg.makePostgresSetupLimiter();
    const result = await handleSetupRequest(req, {
      db: null,
      limiter,
      log: setupLog,
      startSession,
      postgres: {
        run: (body, clientKey) => pg.runPostgresSetup(body, body.password, setupLog, startSession, clientKey, limiter),
      },
    });
    return reply(result.body, result.status);
  }

  /* ---- logout: bodyless, Origin-checked only ---- */
  if (action === "logout") {
    if (!requestOriginIsTrusted(req)) {
      return reply({ error: "Cross-origin request rejected." }, 403);
    }
    await endSession();
    return reply({ ok: true });
  }

  /* ---- login: identifier + password, persistent lockout, generic errors ---- */
  if (action === "login") {
    if (!requestOriginIsTrusted(req)) {
      return reply({ error: "Cross-origin request rejected." }, 403);
    }
    const g = await readJsonBody(req, REQUEST_BODY_LIMITS.authSmall);
    if (!g.ok) return reply({ error: g.error }, g.status);
    // `identifier` is the professional login name or email. `userId` remains
    // accepted only as an internal compatibility alias, never as a UI option.
    const identifier = String(g.body.identifier ?? g.body.userId ?? "");
    const password = String(g.body.password ?? "");
    const lock = await checkLoginLock(identifier);
    if (lock.locked) {
      return reply({ error: "Too many failed attempts. Try again later." }, 429);
    }

    const user = await resolveUserByIdentifier(identifier);
    let credentialValid = false;
    if (user) {
      const credential = await readCredentialState(user.id);
      credentialValid = Boolean(credential && verifyPassword(password, credential.passwordHash));
    }

    if (!user || !credentialValid) {
      const failure = await recordLoginFailure(identifier);
      if (failure.locked) {
        return reply({ error: "Too many failed attempts. Try again later." }, 429);
      }
      return reply({ error: "Wrong user or password." }, 401);
    }

    await clearLoginFailures(identifier);
    await startSession(user.id);
    const credential = await readCredentialState(user.id);
    return reply({
      user: { id: user.id, name: user.name, role: user.role },
      passwordChangeRequired: credential?.mustChange === true,
    });
  }

  /* ---- temporary/forced password change, or voluntary password change ---- */
  if (action === "password-change") {
    const me = await sessionUser({ allowPasswordChange: true });
    if (!me) return reply({ error: "Sign in required." }, 401);
    if (!requestOriginIsTrusted(req)) {
      return reply({ error: "Cross-origin request rejected." }, 403);
    }
    if ((await checkPasswordChangeLock(me.id)).locked) {
      return reply({ error: "Too many failed attempts. Try again later." }, 429);
    }
    const g = await readJsonBody(req, REQUEST_BODY_LIMITS.authSmall);
    if (!g.ok) return reply({ error: g.error }, g.status);
    const currentPassword = typeof g.body.currentPassword === "string" ? g.body.currentPassword : "";
    const newPassword = typeof g.body.newPassword === "string" ? g.body.newPassword : "";
    const result = await changeOwnPassword(me.id, currentPassword, newPassword);
    if (!result.ok) {
      if (result.status === 401 && (await recordPasswordChangeFailure(me.id)).locked) {
        return reply({ error: "Too many failed attempts. Try again later." }, 429);
      }
      return reply({ error: result.error }, result.status);
    }
    await clearPasswordChangeFailures(me.id);
    return reply({ ok: true });
  }

  /* ---- administrator-owned account lifecycle ---- */
  // Authorization FIRST, then the same-origin gate, then body work. A rejected
  // caller can neither enumerate target accounts nor reach the user registry.
  if (action === "accounts") {
    const me = await sessionUser();
    if (!me) return reply({ error: "Sign in required." }, 401);
    if (!requestOriginIsTrusted(req)) return reply({ error: "Cross-origin request rejected." }, 403);
    const g = await readJsonBody(req, REQUEST_BODY_LIMITS.authSmall);
    if (!g.ok) return reply({ error: g.error }, g.status);

    const input = validateManagedAccountInput(g.body);
    if (!input.ok) return reply({ error: input.error }, 400);
    const managed = input.value;
    const hierarchy = canManageRole(me.role, managed.role);
    if (!hierarchy.ok) return reply({ error: hierarchy.error }, 403);

    const stored = await loadState();
    if (!stored) return reply({ error: "No application state found." }, 404);
    const state = parseState(stored.json);
    if (!state) return reply({ error: "Unable to read the user registry." }, 500);
    const unique = assertManagedIdentityUnique(state.users, managed.identity, "");
    if (!unique.ok) return reply({ error: unique.error }, 409);

    const id = `u-${crypto.randomUUID()}`;
    const user = buildManagedUser(managed, me.name, id, new Date().toISOString());
    const next = { ...state, users: [...state.users, user] };
    appendAccountAudit(next, me, "Create account", `${managed.identity.fullName} (${managed.role})`);
    const validation = validateState(next);
    if (!validation.ok) return reply({ error: validation.error }, 400);

    const outcome = await saveState(JSON.stringify(next), stored.version);
    if (!outcome.ok) return reply({ error: "Conflict: another writer saved first. Reload and try again." }, 409);

    // A created account must not be usable with a permanent password. If the
    // credential write fails, compensate the state write so no unauthenticated
    // account is left behind.
    try {
      await setPassword(id, managed.password);
    } catch {
      await saveState(stored.json, outcome.version).catch(() => undefined);
      return reply({ error: "Unable to create the account credentials." }, 500);
    }
    return reply({
      ok: true,
      temporary: true,
      user: {
        id,
        name: user.name,
        role: user.role,
        username: user.username,
        email: user.email,
      },
    }, 201);
  }

  if (action === "account-update") {
    const me = await sessionUser();
    if (!me) return reply({ error: "Sign in required." }, 401);
    if (!requestOriginIsTrusted(req)) return reply({ error: "Cross-origin request rejected." }, 403);
    const g = await readJsonBody(req, REQUEST_BODY_LIMITS.authSmall);
    if (!g.ok) return reply({ error: g.error }, g.status);
    const userId = String(g.body.userId ?? "");
    if (!userId) return reply({ error: "Missing account." }, 400);

    const allowed = ["name", "role", "employeeId", "username", "email", "active", "backupAccess"] as const;
    const patch: ManagedAccountPatch = {};
    for (const key of allowed) {
      if (g.body[key] !== undefined) patch[key] = g.body[key];
    }
    if (!Object.keys(patch).length) return reply({ error: "No changes supplied." }, 400);

    const stored = await loadState();
    if (!stored) return reply({ error: "No application state found." }, 404);
    const state = parseState(stored.json);
    if (!state) return reply({ error: "Unable to read the user registry." }, 500);
    const existing = state.users.find((u) => u.id === userId);
    if (!existing) return reply({ error: "Account not found." }, 404);

    if (userId === me.id && (patch.active !== undefined || patch.role !== undefined || patch.backupAccess !== undefined)) {
      return reply({ error: "You cannot change your own role, status or backup access." }, 403);
    }
    const currentHierarchy = canManageRole(me.role, existing.role);
    if (!currentHierarchy.ok) return reply({ error: currentHierarchy.error }, 403);
    if (patch.role !== undefined) {
      const nextHierarchy = canManageRole(me.role, patch.role);
      if (!nextHierarchy.ok) return reply({ error: nextHierarchy.error }, 403);
    }
    if (patch.active !== undefined && typeof patch.active !== "boolean") {
      return reply({ error: "Invalid account status." }, 400);
    }
    if (patch.backupAccess !== undefined && typeof patch.backupAccess !== "boolean") {
      return reply({ error: "Invalid backup access value." }, 400);
    }
    if (patch.name !== undefined && (typeof patch.name !== "string" || patch.name.trim().length < 2 || patch.name.trim().length > 120)) {
      return reply({ error: "Name must be between 2 and 120 characters." }, 400);
    }
    if (patch.employeeId !== undefined && typeof patch.employeeId !== "string") {
      return reply({ error: "Invalid linked employee." }, 400);
    }

    const lastAdmin = assertLastActiveSuperAdmin(state.users, userId, patch);
    if (!lastAdmin.ok) return reply({ error: lastAdmin.error }, 409);

    if (patch.name !== undefined || patch.username !== undefined || patch.email !== undefined) {
      const identityFields = {
        name: patch.name ?? existing.name,
        username: patch.username ?? existing.username,
        email: patch.email ?? existing.email,
      };
      const identity = validateManagedIdentityFields(identityFields);
      if (!identity.ok) return reply({ error: identity.error }, 400);
      const unique = assertManagedIdentityUnique(state.users, identityFields, userId);
      if (!unique.ok) return reply({ error: unique.error }, 409);
    }

    const updated = applyManagedUserPatch(existing, patch);
    const next = {
      ...state,
      users: state.users.map((u) => (u.id === userId ? updated : u)),
    };
    appendAccountAudit(next, me, "Update account", `${String(updated.name)} (${String(updated.role)}, ${updated.active ? "Active" : "Inactive"})`);
    const validation = validateState(next);
    if (!validation.ok) return reply({ error: validation.error }, 400);

    // Revoke BEFORE the state write: if persistence fails, the account is left
    // signed out, which is the safe direction.
    if (patch.active === false || (patch.role !== undefined && patch.role !== existing.role)) {
      await revokeUserSessions(userId);
    }
    const outcome = await saveState(JSON.stringify(next), stored.version);
    if (!outcome.ok) return reply({ error: "Conflict: another writer saved first. Reload and try again." }, 409);

    return reply({
      ok: true,
      user: {
        id: userId,
        name: updated.name,
        role: updated.role,
        username: updated.username ?? null,
        email: updated.email ?? null,
        active: updated.active,
      },
    });
  }

  /* ---- Super Admin sets or resets any user's password (temporary) ---- */
  // Authorization FIRST: a rejected caller never triggers the Origin gate or
  // the body read. The small auth body limit applies only after that.
  if (action === "password") {
    const me = await sessionUser();
    if (!me || me.role !== "Super Admin") return reply({ error: "Only the Super Admin can set passwords." }, 403);
    if (!requestOriginIsTrusted(req)) {
      return reply({ error: "Cross-origin request rejected." }, 403);
    }
    const g = await readJsonBody(req, REQUEST_BODY_LIMITS.authSmall);
    if (!g.ok) return reply({ error: g.error }, g.status);
    const userId = String(g.body.userId ?? "");
    const password = typeof g.body.password === "string" ? g.body.password : "";
    const policyError = checkPasswordPolicy(password);
    if (policyError === "too_long") return reply({ error: "Password must be at most 128 characters." }, 400);
    if (policyError) return reply({ error: "Password must be at least 8 characters." }, 400);
    if (!(await readUsers()).some((u) => u.id === userId)) {
      return reply({ error: "Unable to update that account." }, 404);
    }
    await setPassword(userId, password);
    return reply({ ok: true, temporary: true });
  }

  return reply({ error: "Not found." }, 404);
}
