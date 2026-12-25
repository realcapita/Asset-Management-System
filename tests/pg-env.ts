/**
 * Shared PostgreSQL environment helpers for the application and test/CLI
 * entry points. Re-exports from lib/pg-env.ts (pure, server-safe) plus
 * loadEnvFile from lib/load-env.ts for entry points.
 */
export * from "../lib/pg-env.ts";
export { loadEnvFile } from "../lib/load-env.ts";
