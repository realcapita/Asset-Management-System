/**
 * Pure rules for administrator-owned account management.
 *
 * Route handlers own authentication, persistence and session revocation. This
 * module only decides whether an identity/role change is valid, so the rules
 * can be tested without a database or a Next.js request context.
 */

import {
  assertUniqueIdentity,
  normalizeAccountIdentity,
  type AccountIdentity,
} from "./account-identity.ts";
import { checkPasswordPolicy } from "./password.ts";

export type ManagedRole = "Super Admin" | "Sub Admin" | "Manager" | "Receptionist";

const RANK: Record<ManagedRole, number> = {
  "Super Admin": 0,
  "Sub Admin": 1,
  Manager: 2,
  Receptionist: 3,
};

const ROLES = new Set<ManagedRole>(Object.keys(RANK) as ManagedRole[]);

export type ManagedAccountInput = {
  name?: unknown;
  role?: unknown;
  employeeId?: unknown;
  username?: unknown;
  email?: unknown;
  password?: unknown;
};

export type ManagedAccountPatch = {
  name?: unknown;
  role?: unknown;
  employeeId?: unknown;
  username?: unknown;
  email?: unknown;
  active?: unknown;
  backupAccess?: unknown;
};

export type ManagedAccountValue = {
  identity: AccountIdentity;
  role: ManagedRole;
  employeeId: string;
  password: string;
};

export type ValidManagedAccount = { ok: true; value: ManagedAccountValue };

export type RuleResult = { ok: true } | { ok: false; error: string };

const trim = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

function normalizeRole(value: unknown): ManagedRole | null {
  return typeof value === "string" && ROLES.has(value as ManagedRole) ? (value as ManagedRole) : null;
}

/** Validates the owner/admin-supplied identity and temporary password. */
export function validateManagedAccountInput(raw: ManagedAccountInput | null | undefined):
  | ValidManagedAccount
  | { ok: false; error: string } {
  const identity = normalizeAccountIdentity({
    // The company context is supplied by the persisted workspace; this helper
    // only validates the administrator-owned account fields.
    companyName: "Managed account",
    fullName: raw?.name,
    username: raw?.username,
    email: raw?.email,
  });
  if (!identity.ok) return { ok: false, error: identity.error };

  const role = normalizeRole(raw?.role);
  if (!role) return { ok: false, error: "Choose a valid role." };

  const password = typeof raw?.password === "string" ? raw.password : "";
  const policyError = checkPasswordPolicy(password);
  if (policyError === "too_long") return { ok: false, error: "Password must be at most 128 characters." };
  if (policyError) return { ok: false, error: "Password must be at least 8 characters." };

  const employeeId = trim(raw?.employeeId);
  if (employeeId.length > 120) return { ok: false, error: "Invalid linked employee." };

  return { ok: true, value: { identity: identity.value, role, employeeId, password } };
}

/** Validates identity fields when an administrator edits an existing account. */
export function validateManagedIdentityFields(raw: {
  name?: unknown;
  username?: unknown;
  email?: unknown;
}): RuleResult & { value?: AccountIdentity } {
  return normalizeAccountIdentity({
    companyName: "Managed account",
    fullName: raw.name,
    username: raw.username,
    email: raw.email,
  });
}

/** Roles below the caller in the hierarchy are the only manageable roles. */
export function canManageRole(actorRole: unknown, targetRole: unknown): RuleResult {
  const actor = normalizeRole(actorRole);
  const target = normalizeRole(targetRole);
  if (!actor || !target) return { ok: false, error: "Invalid role." };
  if (RANK[target] <= RANK[actor]) {
    return { ok: false, error: "You cannot manage a user at an equal or higher level." };
  }
  return { ok: true };
}

/**
 * Prevents a state save from leaving the workspace without an active Super
 * Admin. Only a transition that removes the last active SA is rejected.
 */
export function assertLastActiveSuperAdmin(
  users: unknown,
  targetId: string,
  patch: { role?: unknown; active?: unknown },
): RuleResult {
  if (!Array.isArray(users)) return { ok: false, error: "Invalid user registry." };
  const registry = users.filter(
    (u): u is Record<string, unknown> => Boolean(u) && typeof u === "object" && !Array.isArray(u),
  );
  const target = registry.find((u) => u.id === targetId);
  if (!target) return { ok: false, error: "Account not found." };

  const wasActiveSA = target.role === "Super Admin" && target.active === true;
  const nextRole = patch.role === undefined ? target.role : patch.role;
  const nextActive = patch.active === undefined ? target.active : patch.active;
  const remainsActiveSA = nextRole === "Super Admin" && nextActive === true;

  if (!wasActiveSA || remainsActiveSA) return { ok: true };
  const otherActiveSAs = registry.some(
    (u) => u.id !== targetId && u.role === "Super Admin" && u.active === true,
  );
  if (!otherActiveSAs) {
    return { ok: false, error: "The last active Super Admin cannot be deactivated or demoted." };
  }
  return { ok: true };
}

/** Case-insensitive uniqueness against the authoritative user registry. */
export function assertManagedIdentityUnique(
  users: unknown,
  fields: { username?: unknown; email?: unknown },
  excludeId: string,
): RuleResult {
  return assertUniqueIdentity(users, fields, excludeId);
}

/** Builds a new persisted user record with owner-owned login identity. */
export function buildManagedUser(
  input: ValidManagedAccount["value"],
  actorName: string,
  id: string,
  createdAt: string,
): Record<string, unknown> {
  return {
    id,
    name: input.identity.fullName,
    username: input.identity.username,
    email: input.identity.email,
    role: input.role,
    employeeId: input.employeeId,
    active: true,
    backupAccess: false,
    createdBy: actorName,
    createdAt,
  };
}

/** Applies only allowlisted account fields; never trusts arbitrary patches. */
export function applyManagedUserPatch(
  existing: Record<string, unknown>,
  patch: ManagedAccountPatch,
): Record<string, unknown> {
  const next = { ...existing };
  const copy = [
    "name", "role", "employeeId", "username", "email", "active", "backupAccess",
  ] as const;
  for (const key of copy) {
    if (patch[key] !== undefined) next[key] = patch[key];
  }
  if (typeof next.name === "string") next.name = next.name.trim();
  if (typeof next.username === "string") next.username = next.username.trim();
  if (typeof next.email === "string") next.email = next.email.trim();
  if (typeof next.employeeId === "string") next.employeeId = next.employeeId.trim();
  return next;
}
