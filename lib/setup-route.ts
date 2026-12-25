/**
 * Injectable HTTP handler for POST /api/auth/setup.
 *
 * This module is deliberately database-free: it imports NOTHING from lib/db.ts,
 * opens no database, and creates no schema at import time. It is the only place
 * where request-shape concerns live (content type, streaming body limit, JSON
 * parsing, response mapping). All setup decisions and state transitions remain
 * in the runSetup() service in lib/setup.ts — Cases A/B/C/D are never duplicated
 * here.
 *
 * The production route (app/api/auth/[action]/route.ts) is a thin adapter that
 * supplies the real database handle, limiter, logger and startSession; tests
 * supply in-memory replacements. Nothing in the tests imports lib/db.ts or the
 * route module, so the live database is never opened.
 *
 * Processing order (fixed, enforced by tests):
 *   1. limiter.check(clientKey) — exactly once, BEFORE the body is read.
 *   2. 429 when limited, without reading the body.
 *   3. Content-Type validation (exact media type application/json, parameters allowed).
 *   4. Streamed body read with a hard 64 KB cap (Content-Length is NOT trusted;
 *      a chunked or oversized stream is still cut off mid-read).
 *   5. On overflow: cancel the reader and return 413.
 *   6. Safe JSON parse.
 *   7. Request-shape validation.
 *   8. Delegate to runSetup().
 *   9. Map the service reply to the HTTP response.
 */

import type { SetupBody, SetupLogger } from "./setup.ts";
import type { AsyncSetupLimiter, SetupLimiter } from "./setup-limit.ts";

/** Hard cap on the raw request body. Kept in one place; tests assert against it. */
export const SETUP_BODY_MAX_BYTES = 64 * 1024;

/**
 * Deterministic shared fallback client key.
 *
 * SECURITY TRADE-OFF (documented, deliberate): this project has no verified
 * trusted-proxy configuration, and X-Forwarded-For / X-Real-IP are
 * client-spoofable, so they must not be used. With no trustworthy per-client
 * identity available, every request shares ONE rate-limit bucket. That is fail
 * closed: it still stops credential stuffing and body-flood attacks, but a
 * single misbehaving client can 429 innocent clients (denial-of-service risk).
 * Do not widen this into per-client keys without first establishing a trusted
 * proxy configuration.
 */
export const SETUP_FALLBACK_CLIENT_KEY = "shared-unidentified-client";

export type SetupHandlerDeps = {
  /** Unused legacy dependency slot; not used by the PostgreSQL-only runtime. */
  db?: unknown | null;
  /** Persistent setup limiter. check() is called by THIS handler exactly once. */
  limiter: SetupLimiter | AsyncSetupLimiter;
  /** Structured logger; entries never carry passwords, hashes, tokens or raw keys. */
  log: SetupLogger;
  /** Real session creator in production (lib/auth.ts startSession), injectable in tests. */
  startSession: (userId: string) => Promise<void>;
  /**
   * Derives the rate-limit key from the request. Defaults to the shared
   * fallback key because no trusted client identity exists. Injectable only so
   * tests can observe key propagation.
   */
  clientKeyOf?: (req: Request) => string;
  /** PostgreSQL setup executor (required in PostgreSQL-only runtime). */
  postgres?: {
    run: (body: SetupBody, clientKey: string) => Promise<{ status: number; body: Record<string, unknown> }>;
  };
};

type JsonBody = Record<string, unknown>;

const reply = (data: Record<string, unknown>, status: number) => ({ status, body: data }) as const;

/**
 * Strict Content-Type check: the media type must be exactly application/json,
 * with legitimate RFC 2045 parameters allowed (charset=utf-8, boundary=..., etc.).
 *
 * Deliberately REJECTS look-alikes that a substring test would accept:
 *   application/jsonx, text/application/json, application/json-seq, text/json,
 *   and any other type that merely CONTAINS "application/json".
 * A missing Content-Type is also rejected: an explicit JSON declaration is
 * required before any bytes are consumed.
 *
 * Parameter segments must be well-formed: `name=value` with a non-empty name and
 * a non-empty value. Malformed segments — empty segments, missing names, missing
 * `=`, empty values (e.g. "application/json;", "; charset", "; charset=", "; =utf-8")
 * — are rejected. This is deliberately a SMALL, documented check for this one
 * endpoint, not a general MIME parser: it enforces exactly the grammar this route
 * is willing to trust and fails closed on anything else.
 */
function contentTypeIsJson(req: Request): boolean {
  const ct = req.headers.get("content-type");
  if (ct === null) return false;
  const segments = ct.split(";");
  const mediaType = segments[0]!.trim().toLowerCase();
  if (mediaType !== "application/json") return false;
  for (let i = 1; i < segments.length; i++) {
    const seg = segments[i]!.trim();
    if (seg === "") return false; // empty segment (trailing/duplicate semicolon)
    const eq = seg.indexOf("=");
    if (eq < 0) return false; // missing "="
    if (seg.slice(0, eq).trim() === "") return false; // missing parameter name
    if (seg.slice(eq + 1).trim() === "") return false; // empty parameter value
  }
  return true;
}

/**
 * Reads the body as a stream, enforcing SETUP_BODY_MAX_BYTES as bytes arrive.
 * Returns { tooLarge: true } after cancelling the reader, or the raw bytes.
 * This is the only path that enforces the size limit — Content-Length alone
 * would be trivially bypassed with chunked encoding. The reader is cancelled
 * on overflow and always released in finally.
 */
async function readBodyLimited(
  req: Request,
  limit: number,
): Promise<{ tooLarge: true; bytes: number } | { tooLarge: false; bytes: Uint8Array }> {
  const reader = req.body?.getReader();
  if (!reader) return { tooLarge: false, bytes: new Uint8Array(0) };

  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        total += value.byteLength;
        if (total > limit) {
          // Stop reading immediately and release the stream; the response is
          // already 413 and the connection should not be drained of the flood.
          await reader.cancel().catch(() => undefined);
          return { tooLarge: true, bytes: total };
        }
        chunks.push(value);
      }
    }
  } finally {
    // Always release the reader, even on overflow or caller errors.
    await reader.cancel().catch(() => undefined);
  }

  if (chunks.length === 0) return { tooLarge: false, bytes: new Uint8Array(0) };
  if (chunks.length === 1) return { tooLarge: false, bytes: chunks[0] };
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return { tooLarge: false, bytes: out };
}

function decodeBody(raw: Uint8Array): string {
  return new TextDecoder("utf-8", { fatal: false }).decode(raw);
}

/**
 * Validates the setup request shape without trusting values.
 * New first-run requests carry owner identity fields. Legacy `state` is only
 * accepted for the recovery/Case-C login path; the setup service never uses it
 * to create a workspace.
 */
function assertShape(parsed: unknown): parsed is JsonBody {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return false;
  const body = parsed as JsonBody;
  if (body.password === undefined) return false;
  const hasIdentity = ["companyName", "fullName", "username", "email"].some(
    (key) => body[key] !== undefined,
  );
  return hasIdentity || body.state !== undefined;
}

export async function handleSetupRequest(req: Request, deps: SetupHandlerDeps) {
  const clientKeyOf = deps.clientKeyOf ?? (() => SETUP_FALLBACK_CLIENT_KEY);
  const clientKey = clientKeyOf(req);

  // 1-2. Exactly one limiter check, before any body work. Storage failure
  //      (missing setup_limits table, I/O error) must fail closed as 503, not
  //      silently disable rate limiting.
  let allowed: boolean;
  try {
    allowed = (await deps.limiter.check(clientKey)).allowed;
  } catch (e) {
    deps.log({
      level: "error",
      event: "limiter_unavailable",
      reason: e instanceof Error ? e.name : "unknown_error",
    });
    return reply({ error: "Service temporarily unavailable." }, 503);
  }
  if (!allowed) {
    deps.log({ level: "warn", event: "rate_limit_exceeded" });
    return reply({ error: "Too many attempts. Try again later." }, 429);
  }

  // 3. Content type — reject non-JSON before spending any read work.
  if (!contentTypeIsJson(req)) {
    return reply({ error: "Content-Type must be application/json." }, 400);
  }

  try {
    // 4-5. Streamed body with a hard cap; oversized requests never reach parsing.
    const raw = await readBodyLimited(req, SETUP_BODY_MAX_BYTES);
    if (raw.tooLarge) {
      return reply({ error: "Request body too large." }, 413);
    }

    // 6-7. Safe parse + shape validation. Empty body and malformed JSON both
    //      normalize to 400; parse errors never leak internals.
    if (raw.bytes.byteLength === 0) {
      return reply({ error: "Missing JSON body." }, 400);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(decodeBody(raw.bytes));
    } catch {
      return reply({ error: "Invalid JSON." }, 400);
    }
    if (!assertShape(parsed)) {
      return reply({ error: "Expected company details, administrator identity and password." }, 400);
    }

    // 8. All setup decisions stay inside the service. The handler never
    //    re-checks passwords, never writes state, never duplicates Cases A/B/C/D.
    const setupBody = parsed as SetupBody;
    if (!deps.postgres) {
      return reply({ error: "Setup backend unavailable." }, 503);
    }
    const result = await deps.postgres.run(setupBody, clientKey);
    // 9. The service owns status semantics (200/400/401/409/500).
    return reply(result.body, result.status);
  } catch (e) {
    // Stream I/O or any other unexpected failure: fail closed, leak nothing.
    // Only the error CLASS NAME is logged — raw messages can carry SQL text,
    // passwords or tokens from upstream errors, and logs must never carry those.
    deps.log({
      level: "error",
      event: "setup_request_failed",
      reason: e instanceof Error ? e.name : "unknown_error",
    });
    return reply({ error: "Internal server error." }, 500);
  }
}
