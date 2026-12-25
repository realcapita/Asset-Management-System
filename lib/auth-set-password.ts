/**
 * Legacy SQLite password transaction helper.
 *
 * PostgreSQL-only runtime uses `lib/auth.ts` setPassword()/PG transactions.
 * This module is retained as a fail-fast guard to prevent accidental SQLite use.
 */
export type CredentialPolicy = "temporary" | "permanent";

export function setPasswordTx(): void {
  throw new Error("SQLite password transaction path is no longer supported. Use PostgreSQL runtime.");
}

export function completePasswordChangeTx(): void {
  throw new Error("SQLite password transaction path is no longer supported. Use PostgreSQL runtime.");
}
