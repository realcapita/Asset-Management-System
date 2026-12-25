/**
 * Company-owned account identities.
 *
 * Login uses a normalized username or email chosen by the owner/admin. The
 * internal user id is never a credential identifier and is never shown on the
 * login screen. All comparisons are case-insensitive and trimmed; callers store
 * the display values and compare the normalized keys.
 */

const USERNAME_RE = /^[A-Za-z0-9._-]{3,32}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type AccountIdentityInput = {
  companyName?: unknown;
  fullName?: unknown;
  username?: unknown;
  email?: unknown;
};

export type AccountIdentity = {
  companyName: string;
  fullName: string;
  username: string;
  email: string;
  usernameKey: string;
  emailKey: string;
};

export type IdentityResult = { ok: true; value: AccountIdentity } | { ok: false; error: string };

export type IdentityFields = {
  usernameKey?: unknown;
  emailKey?: unknown;
  username?: unknown;
  email?: unknown;
};

const trim = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** Normalizes an identifier for case-insensitive comparison. */
export function loginKey(identifier: unknown): string {
  return trim(identifier).toLowerCase();
}

/** Normalizes an account identity supplied by an owner or administrator. */
export function normalizeAccountIdentity(raw: AccountIdentityInput | null | undefined): IdentityResult {
  const companyName = trim(raw?.companyName);
  const fullName = trim(raw?.fullName);
  const username = trim(raw?.username);
  const email = trim(raw?.email);

  if (companyName.length < 2 || companyName.length > 120) {
    return { ok: false, error: "Company name must be between 2 and 120 characters." };
  }
  if (fullName.length < 2 || fullName.length > 120) {
    return { ok: false, error: "Full name must be between 2 and 120 characters." };
  }
  if (!USERNAME_RE.test(username)) {
    return { ok: false, error: "Username must be 3-32 characters (letters, numbers, dot, dash or underscore)." };
  }
  if (email.length > 254 || !EMAIL_RE.test(email)) {
    return { ok: false, error: "Enter a valid email address." };
  }

  return {
    ok: true,
    value: {
      companyName,
      fullName,
      username,
      email,
      usernameKey: username.toLowerCase(),
      emailKey: email.toLowerCase(),
    },
  };
}

/** True when the supplied login identifier belongs to this account. */
export function accountMatchesIdentifier(
  user: { username?: unknown; email?: unknown } | null | undefined,
  identifier: unknown,
): boolean {
  const key = loginKey(identifier);
  if (!key || !user) return false;
  if (key.includes("@")) return loginKey(user.email) === key && Boolean(user.email);
  return loginKey(user.username) === key && Boolean(user.username);
}

/**
 * Rejects duplicate usernames/emails in the user registry. `excludeId` allows
 * the admin edit flow to keep a user's own identity while changing other data.
 */
export function assertUniqueIdentity(
  users: unknown,
  fields: IdentityFields,
  excludeId: string,
): { ok: true } | { ok: false; error: string } {
  if (!Array.isArray(users)) return { ok: false, error: "Invalid user registry." };
  const usernameKey = loginKey(fields.usernameKey ?? fields.username);
  const emailKey = loginKey(fields.emailKey ?? fields.email);
  for (const item of users) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const u = item as Record<string, unknown>;
    if (excludeId && typeof u.id === "string" && u.id === excludeId) continue;
    if (usernameKey && loginKey(u.username) === usernameKey) {
      return { ok: false, error: "That username is already in use." };
    }
    if (emailKey && loginKey(u.email) === emailKey) {
      return { ok: false, error: "That email address is already in use." };
    }
  }
  return { ok: true };
}
