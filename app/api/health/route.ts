import { NextResponse } from "next/server";
import { pingDatabase } from "../../../lib/db-runtime";

export const dynamic = "force-dynamic";

/** Unauthenticated liveness/readiness probe for process supervisors. */
export async function GET() {
  try {
    await pingDatabase();
    return NextResponse.json({ status: "ok" });
  } catch {
    // Never expose database errors, hostnames or credentials in a probe.
    return NextResponse.json({ status: "degraded" }, { status: 503 });
  }
}
