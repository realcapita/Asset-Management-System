/** Shared contract for versioned app_state writes in the PostgreSQL runtime. */

/**
 * `"latest"` mutates the already-locked authoritative row without trusting a
 * client-supplied version. Only server-owned actions use it; ordinary client
 * saves must provide an explicit number (or null for the first seed).
 */
export type ExpectedVersion = number | null | "latest";

/**
 * Runs inside the write transaction with the authoritative JSON currently in
 * the database. Returning identical JSON is a no-op (idempotent retry).
 */
export type StateTransform = (serverJson: string) => string;
