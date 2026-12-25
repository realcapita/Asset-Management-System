/**
 * Server-owned stock monitoring persistence helpers.
 *
 * All transformations run inside the same locked app_state transaction as
 * the inventory save. Monitoring fields from a client payload are never
 * trusted: the authoritative server copy is preserved and reconciled.
 */

import type { Db } from "./inventory-ops.ts";
import type { MonitoringActor, MonitoringResult } from "./stock-monitoring.ts";
import { reconcileStockMonitoring } from "./stock-monitoring.ts";
import { validateState } from "./validate-state.ts";
import { saveState } from "./db-runtime.ts";
import { nowIso } from "./inventory-ops.ts";

export class MonitoringActionError extends Error {}

function parseState(json: string): Db {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new MonitoringActionError("Unable to read application state.");
  }
  const validation = validateState(parsed);
  if (!validation.ok) throw new MonitoringActionError(validation.error);
  return parsed as Db;
}

/**
 * Used by PUT /api/db: keep server-owned monitoring/history while accepting
 * the client's new inventory documents and ledger, then derive alerts from
 * the authoritative stock in one transaction.
 */
export function mergeMonitoringOnSave(incomingJson: string, serverJson: string): string {
  const incoming = parseState(incomingJson);
  let server: Db | null = null;
  try {
    server = parseState(serverJson);
  } catch {
    server = null;
  }
  const merged: Db = {
    ...incoming,
    stockMonitoring: server?.stockMonitoring ?? [],
    stockNotifications: server?.stockNotifications ?? [],
  };
  return JSON.stringify(reconcileStockMonitoring(merged));
}

export type MonitoringAction = (db: Db, actor: MonitoringActor, at: string) => MonitoringResult;

/**
 * Runs an explicit monitoring action against the locked authoritative state.
 * Uses "latest" so concurrent stock saves serialize safely; an unchanged
 * result is an idempotent no-op and does not consume a version.
 */
export async function runMonitoringAction(
  action: MonitoringAction,
  actor: MonitoringActor,
): Promise<{ ok: true; version: number } | { ok: false; error: string; status: number }> {
  const at = nowIso();
  try {
    const outcome = await saveState("{}", "latest", (serverJson) => {
      if (!serverJson || serverJson === "{}") {
        throw new MonitoringActionError("No application state exists yet.");
      }
      const db = parseState(serverJson);
      const canonicalServerJson = JSON.stringify(db);
      const result = action(db, actor, at);
      if (!result.ok) throw new MonitoringActionError(result.error);
      const json = JSON.stringify(reconcileStockMonitoring(result.db, at));
      // Confirm the transformed state is valid before it is committed. Return
      // the original bytes for an idempotent no-op so saveState does not burn
      // a version on repeated confirmation/acknowledgment.
      parseState(json);
      return json === canonicalServerJson ? serverJson : json;
    });
    if (!outcome.ok) {
      return { ok: false, error: "Conflict: reload and try again.", status: 409 };
    }
    return { ok: true, version: outcome.version };
  } catch (error) {
    if (error instanceof MonitoringActionError) return { ok: false, error: error.message, status: 400 };
    throw error;
  }
}
