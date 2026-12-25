/**
 * Legacy SQLite clear path removed. PostgreSQL-only runtime uses
 * `clearAppState()` in `lib/db-pg.ts`.
 */
export function clearAllData(): void {
  throw new Error("SQLite clear path is no longer supported. Configure PostgreSQL.");
}
