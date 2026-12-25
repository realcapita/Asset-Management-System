import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  clampReminderSeconds,
  DEFAULT_REMINDER_SECONDS,
  MAX_REMINDER_SECONDS,
  MIN_REMINDER_SECONDS,
  pruneSignalState,
  shouldSignalAlert,
  type StockAlertSignalState,
} from "../lib/stock-alert-signals.ts";

describe("stock alert signals", () => {
  it("clamps reminder seconds and defaults", () => {
    assert.equal(clampReminderSeconds(undefined), DEFAULT_REMINDER_SECONDS);
    assert.equal(clampReminderSeconds("nope"), DEFAULT_REMINDER_SECONDS);
    assert.equal(clampReminderSeconds(1), MIN_REMINDER_SECONDS);
    assert.equal(clampReminderSeconds(99999), MAX_REMINDER_SECONDS);
    assert.equal(clampReminderSeconds(60), 60);
  });

  it("signals new active alert once, then reminders only after interval", () => {
    let state: StockAlertSignalState = { seenAlertIds: {}, lastSignalAt: {} };
    const now = Date.parse("2026-01-01T00:00:00.000Z");
    const reminderMs = 60_000;

    const first = shouldSignalAlert({ alertId: "a1", active: true, nowMs: now, reminderMs, state, critical: false });
    assert.equal(first.signal, true);
    assert.equal(first.kind, "new");
    state = first.next;

    const againSoon = shouldSignalAlert({ alertId: "a1", active: true, nowMs: now + 30_000, reminderMs, state, critical: false });
    assert.equal(againSoon.signal, false);
    state = againSoon.next;

    const reminder = shouldSignalAlert({ alertId: "a1", active: true, nowMs: now + 60_000, reminderMs, state, critical: false });
    assert.equal(reminder.signal, true);
    assert.equal(reminder.kind, "reminder");
  });

  it("critical alerts get critical signal kinds", () => {
    const state: StockAlertSignalState = { seenAlertIds: {}, lastSignalAt: {} };
    const now = Date.parse("2026-01-01T00:00:00.000Z");
    const first = shouldSignalAlert({ alertId: "c1", active: true, nowMs: now, reminderMs: 60_000, state, critical: true });
    assert.equal(first.kind, "critical-new");
    const reminder = shouldSignalAlert({ alertId: "c1", active: true, nowMs: now + 60_000, reminderMs: 60_000, state: first.next, critical: true });
    assert.equal(reminder.kind, "critical-reminder");
  });

  it("does not signal inactive alerts and prunes resolved ids", () => {
    const base: StockAlertSignalState = {
      seenAlertIds: { a1: true, old: true },
      lastSignalAt: { a1: "2026-01-01T00:00:00.000Z", old: "2026-01-01T00:00:00.000Z" },
    };
    const inactive = shouldSignalAlert({ alertId: "a1", active: false, nowMs: Date.now(), reminderMs: 60_000, state: base });
    assert.equal(inactive.signal, false);

    const pruned = pruneSignalState(base, new Set(["a1"]));
    assert.deepEqual(pruned.seenAlertIds, { a1: true });
    assert.deepEqual(Object.keys(pruned.lastSignalAt), ["a1"]);
  });
});
