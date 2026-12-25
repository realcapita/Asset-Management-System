import { NextResponse } from "next/server";
import { sessionUser } from "../../../lib/auth.ts";
import { loadState } from "../../../lib/db-runtime.ts";
import { readJsonBody, REQUEST_BODY_LIMITS, requestOriginIsTrusted } from "../../../lib/request-guard.ts";
import {
  acknowledgeNotification,
  canAcknowledgeAlert,
  canApproveAdjustment,
  canConfirmInitialStock,
  canCorrectBaseline,
  confirmInitialStock,
  correctBaseline,
  resolveNotification,
} from "../../../lib/stock-monitoring.ts";
import { runMonitoringAction } from "../../../lib/stock-monitoring-store.ts";
import type { Db } from "../../../lib/inventory-ops.ts";

const reply = (data: unknown, status = 200) => NextResponse.json(data, { status });

/**
 * Server-owned stock-monitoring actions. Every action re-reads the
 * authoritative state inside the locked save transaction, checks the
 * caller's persisted permission, and appends an audited history record.
 * No client-supplied quantity is accepted without an explicit action.
 */
export async function POST(req: Request) {
  const me = await sessionUser();
  if (!me) return reply({ error: "Sign in required." }, 401);
  if (!requestOriginIsTrusted(req)) return reply({ error: "Cross-origin request rejected." }, 403);
  const bodyResult = await readJsonBody(req, REQUEST_BODY_LIMITS.authSmall);
  if (!bodyResult.ok) return reply({ error: bodyResult.error }, bodyResult.status);
  const body = bodyResult.body;
  const action = body.action;
  const actor = { id: me.id, name: me.name, role: me.role };

  if (action === "confirm-initial") {
    const productId = typeof body.productId === "string" ? body.productId : "";
    const qty = body.qty;
    const thresholdPercent = body.thresholdPercent;
    if (!productId || typeof qty !== "number") return reply({ error: "Product and quantity are required." }, 400);
    if (thresholdPercent !== undefined && (typeof thresholdPercent !== "number" || !Number.isInteger(thresholdPercent) || thresholdPercent < 1 || thresholdPercent > 100)) {
      return reply({ error: "Threshold percentage must be an integer between 1 and 100." }, 400);
    }
    const result = await runMonitoringAction((db: Db, a, at) => {
      if (!canConfirmInitialStock(db, a.role)) return { ok: false, error: "You do not have permission to confirm initial stock." };
      // A baseline confirmation that differs from current stock creates an
      // applied adjustment. It must obey the same approval rule as every
      // other adjustment, not just the product.manage permission.
      const adjustmentNeedsApproval = db.settings?.approvals?.adjustment === true;
      const canAdjust = canCorrectBaseline(db, a.role)
        && (!adjustmentNeedsApproval || canApproveAdjustment(db, a.role));
      return confirmInitialStock(db, {
        productId,
        qty,
        thresholdPercent: typeof thresholdPercent === "number" ? thresholdPercent : undefined,
        actor: a,
        at,
        canAdjust,
      });
    }, actor);
    return result.ok ? reply({ ok: true, version: result.version }) : reply({ error: result.error }, result.status);
  }

  if (action === "correct-baseline") {
    const productId = typeof body.productId === "string" ? body.productId : "";
    const qty = body.qty;
    const reason = typeof body.reason === "string" ? body.reason : "";
    const thresholdPercent = body.thresholdPercent;
    if (!productId || typeof qty !== "number" || !reason.trim()) {
      return reply({ error: "Product, quantity and reason are required." }, 400);
    }
    if (thresholdPercent !== undefined && (typeof thresholdPercent !== "number" || !Number.isInteger(thresholdPercent) || thresholdPercent < 1 || thresholdPercent > 100)) {
      return reply({ error: "Threshold percentage must be an integer between 1 and 100." }, 400);
    }
    const result = await runMonitoringAction((db: Db, a, at) => {
      if (!canCorrectBaseline(db, a.role)) return { ok: false, error: "You do not have permission to correct a baseline." };
      return correctBaseline(db, { productId, qty, thresholdPercent: typeof thresholdPercent === "number" ? thresholdPercent : undefined, reason, actor: a, at });
    }, actor);
    return result.ok ? reply({ ok: true, version: result.version }) : reply({ error: result.error }, result.status);
  }

  if (action === "acknowledge" || action === "resolve") {
    const notificationId = typeof body.notificationId === "string" ? body.notificationId : "";
    if (!notificationId) return reply({ error: "Notification id is required." }, 400);
    const result = await runMonitoringAction((db: Db, a, at) => {
      if (!canAcknowledgeAlert(db, a.role)) return { ok: false, error: "You do not have permission to manage stock alerts." };
      return action === "acknowledge"
        ? acknowledgeNotification(db, { notificationId, actor: a, at })
        : resolveNotification(db, { notificationId, actor: a, at });
    }, actor);
    return result.ok ? reply({ ok: true, version: result.version }) : reply({ error: result.error }, result.status);
  }

  return reply({ error: "Unknown action." }, 404);
}

/** Health/readiness for the monitoring feature, authenticated. */
export async function GET() {
  const me = await sessionUser();
  if (!me) return reply({ error: "Sign in required." }, 401);
  const state = await loadState();
  if (!state) return reply({ error: "No application state." }, 404);
  return reply({ ok: true, version: state.version });
}
