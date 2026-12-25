/**
 * SQLite runtime engine has been removed.
 * This module is retained only as a fail-fast guard to prevent accidental
 * SQLite runtime usage. PostgreSQL is the only supported runtime.
 */
export const sql = new Proxy({} as Record<string, never>, {
  get() {
    throw new Error(
      "SQLite runtime is no longer supported. Configure PostgreSQL via DATABASE_URL or PGHOST/PGPORT/PGDATABASE/PGUSER/PGPASSWORD.",
    );
  },
});

export type StoredUser = {
  id: string; name: string; role: string; active: boolean; backupAccess: boolean;
  username?: string; email?: string;
};

export function loadState(): { json: string; version: number } | null {
  throw new Error("SQLite runtime is no longer supported. Use PostgreSQL runtime.");
}

export type SaveOutcome =
  | { ok: true; version: number }
  | { ok: false; state: string; version: number }
  | { ok: false; state: null; version: null };

export function saveState(): SaveOutcome {
  throw new Error("SQLite runtime is no longer supported. Use PostgreSQL runtime.");
}

export function initializeAppState(): void {
  throw new Error("SQLite runtime is no longer supported. Use PostgreSQL runtime.");
}

export function readUsers(): StoredUser[] {
  throw new Error("SQLite runtime is no longer supported. Use PostgreSQL runtime.");
}

export function getTable(): never[] {
  throw new Error("SQLite runtime is no longer supported. Use PostgreSQL runtime.");
}

export function getRow(): undefined {
  throw new Error("SQLite runtime is no longer supported. Use PostgreSQL runtime.");
}

export function insertRow(): void {
  throw new Error("SQLite runtime is no longer supported. Use PostgreSQL runtime.");
}

export function updateRow(): void {
  throw new Error("SQLite runtime is no longer supported. Use PostgreSQL runtime.");
}

export function deleteRow(): void {
  throw new Error("SQLite runtime is no longer supported. Use PostgreSQL runtime.");
}

export function camelizeRow(row: Record<string, unknown>): Record<string, unknown> {
  return row;
}

export function initializeDatabase(): void {
  throw new Error("SQLite runtime is no longer supported. Use PostgreSQL runtime.");
}
