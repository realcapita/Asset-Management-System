export type StockAlertSignalKind = "new" | "reminder" | "critical-new" | "critical-reminder";

export type StockAlertSignalState = {
  seenAlertIds: Record<string, true>;
  lastSignalAt: Record<string, string>; // alertId -> ISO
  lastGlobalSignalAt?: string;
};

export const DEFAULT_REMINDER_SECONDS = 60;
export const MIN_REMINDER_SECONDS = 15;
export const MAX_REMINDER_SECONDS = 600;

export function clampReminderSeconds(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return DEFAULT_REMINDER_SECONDS;
  return Math.min(MAX_REMINDER_SECONDS, Math.max(MIN_REMINDER_SECONDS, Math.round(n)));
}

export function shouldSignalAlert(args: {
  alertId: string;
  active: boolean;
  nowMs: number;
  reminderMs: number;
  state: StockAlertSignalState;
  critical?: boolean;
}): { signal: boolean; kind?: StockAlertSignalKind; next: StockAlertSignalState } {
  const { alertId, active, nowMs, reminderMs, state, critical } = args;
  if (!active) return { signal: false, next: state };
  const seen = !!state.seenAlertIds[alertId];
  const last = Date.parse(state.lastSignalAt[alertId] ?? "");
  const next: StockAlertSignalState = {
    seenAlertIds: seen ? state.seenAlertIds : { ...state.seenAlertIds, [alertId]: true },
    lastSignalAt: { ...state.lastSignalAt },
    lastGlobalSignalAt: state.lastGlobalSignalAt,
  };
  if (!seen || !Number.isFinite(last)) {
    const kind: StockAlertSignalKind = critical ? "critical-new" : "new";
    next.lastSignalAt[alertId] = new Date(nowMs).toISOString();
    next.lastGlobalSignalAt = next.lastSignalAt[alertId];
    return { signal: true, kind, next };
  }
  if (nowMs - last >= reminderMs) {
    const kind: StockAlertSignalKind = critical ? "critical-reminder" : "reminder";
    next.lastSignalAt[alertId] = new Date(nowMs).toISOString();
    next.lastGlobalSignalAt = next.lastSignalAt[alertId];
    return { signal: true, kind, next };
  }
  return { signal: false, next };
}

export function pruneSignalState(state: StockAlertSignalState, activeIds: Set<string>): StockAlertSignalState {
  let changed = false;
  const seenAlertIds: Record<string, true> = {};
  const lastSignalAt: Record<string, string> = {};
  for (const id of Object.keys(state.seenAlertIds)) {
    if (activeIds.has(id)) seenAlertIds[id] = true;
    else changed = true;
  }
  for (const id of Object.keys(state.lastSignalAt)) {
    if (activeIds.has(id)) lastSignalAt[id] = state.lastSignalAt[id];
    else changed = true;
  }
  if (!changed && Object.keys(seenAlertIds).length === Object.keys(state.seenAlertIds).length) return state;
  return { seenAlertIds, lastSignalAt, lastGlobalSignalAt: state.lastGlobalSignalAt };
}
