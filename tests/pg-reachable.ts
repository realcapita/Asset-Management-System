import type { TestContext } from "node:test";
import { assertSafePgTestEnv } from "./test-target-guard.ts";

/**
 * Returns true when an approved disposable PostgreSQL target accepts connections.
 * Fail-closed: refuses protected/unknown targets before importing db-pg.
 */
export async function pgReachable(): Promise<boolean> {
  try {
    assertSafePgTestEnv(process.env);
    const pg = await import("../lib/db-pg.ts");
    await pg.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}

/** Skips the test when PG is unreachable or target is not an approved disposable DB. */
export async function skipUnlessPg(
  t: TestContext,
  label = "PostgreSQL target unreachable or not an approved disposable database",
): Promise<boolean> {
  try {
    assertSafePgTestEnv(process.env);
  } catch {
    t.skip(label);
    return false;
  }
  const reachable = await pgReachable();
  if (!reachable) {
    t.skip(label);
    return false;
  }
  return true;
}
