/**
 * Setup rate limiter contracts.
 *
 * PostgreSQL-only runtime uses the async PostgreSQL limiter in `lib/db-pg.ts`.
 * Legacy SQLite limiter implementation has been removed from runtime paths.
 */

export const MAX_FAILS = 5;
export const LOCK_MS = 10 * 60 * 1000; // 10 minutes
export const MAX_PER_MIN = 10;
export const WINDOW_MS = 60 * 1000;

export class SetupLimiterError extends Error {
  constructor(message = "Rate limiter unavailable") {
    super(message);
    this.name = "SetupLimiterError";
  }
}

export type SetupLimitRow = {
  key: string;
  fails: number;
  locked_until: number;
  window_start: number;
  requests: number;
};

export type SetupLimiter = {
  check(key: string): { allowed: boolean };
  failure(key: string): void;
  success(key: string): void;
};

export type AsyncSetupLimiter = {
  check(key: string): Promise<{ allowed: boolean }>;
  failure(key: string): Promise<void>;
  success(key: string): Promise<void>;
};

/** Legacy SQLite limiter removed; use PostgreSQL limiter. */
export function ensureSetupLimits(_db?: unknown): void {
  void _db;
  throw new SetupLimiterError("SQLite setup limiter is no longer supported. Configure PostgreSQL.");
}

export function makeLimiter(_db?: unknown, _clock: () => number = () => Date.now()): SetupLimiter {
  void _db;
  void _clock;
  throw new SetupLimiterError("SQLite setup limiter is no longer supported. Configure PostgreSQL.");
}
