/**
 * Phase 2.9 — shared request-hardening for state-changing endpoints.
 *
 * Three guards, applied in this order by the routes that mutate state
 * (`app/api/db/route.ts`, `app/api/auth/[action]/route.ts`, plus the stricter
 * upload mutations in `app/api/uploads/**`):
 *
 *   1. `requestOriginIsTrusted()` — same-origin / CSRF gate for mutating
 *      methods. Absent Origin (curl, same-origin fetch, server agents) is
 *      ALLOWED; a present Origin must EXACTLY equal the request Host
 *      (scheme + "://" + host). No env var, no configured production
 *      domain, no forwarded headers — mirroring ADR-005, no trust anchor
 *      is invented and X-Forwarded-* is never trusted.
 *   2. `contentTypeIsJson()` — exact media type `application/json` with
 *      well-formed RFC 2045 parameters (copied from the Phase 2.2 setup
 *      gate in `lib/setup-route.ts`; look-alikes such as
 *      `application/json-seq` are rejected).
 *   3. `readBodyLimited()` — the request body is read as a STREAM with a
 *      hard byte cap. Content-Length is NOT trusted: chunked requests and
 *      declared-small-but-actually-large streams are cut off mid-read,
 *      and the reader is cancelled on overflow so the flood is not
 *      drained into memory.
 *
 * `safeJsonParse()` normalizes empty and malformed bodies to a controlled
 * 400-class failure instead of a thrown 500.
 */

/**
 * Per-endpoint raw request-body caps. Justified by what each caller sends:
 *   - login / logout / password: small JSON credentials  → 8 KB
 *   - setup: seed state, ~5.3 KB in-repo (`lib/setup.ts`) → 64 KB (as before)
 *   - save: whole-state blob, validated to 10 MB post-parse by
 *     `lib/validate-state.ts` → the raw body (base64-ish JSON text) may be
 *     larger than the parsed state, so 12 MB keeps the 10 MB state cap
 *     reachable while still bounding the read.
 * Caps are enforced WHILE STREAMING (`readBodyLimited`), never from
 * Content-Length alone.
 */
export const REQUEST_BODY_LIMITS = {
  authSmall: 8 * 1024,
  setup: 64 * 1024,
  save: 12 * 1024 * 1024,
  // Restore bodies embed attachments as base64, so a valid backup with only a
  // handful of images is far larger than a normal state save.
  restore: 64 * 1024 * 1024,
  // Multipart upload envelope: 5 MB maximum file bytes plus multipart
  // boundaries/fields. Enforced WHILE STREAMING, never from Content-Length.
  upload: 6 * 1024 * 1024 + 64 * 1024,
} as const;

/**
 * Same-origin check for CSRF protection on state-changing requests.
 *
 * The session cookie (`pids_session`) is httpOnly + SameSite=Lax
 * (`lib/auth.ts`). Lax does not protect mutating methods triggered
 * cross-site via fetch/XMLHttpRequest, so an explicit Origin gate is
 * required. The deployment domain is NOT configured anywhere in this
 * project (no env var, no reverse-proxy file), so the only origin that
 * can be trusted without inventing a trust anchor is the request's own
 * host: an attacker page cannot make a victim's browser send an Origin
 * that equals the target site's own host.
 *
 * - No Origin header → allowed (curl, server-to-server, same-origin
 *   fetch). Cookies still have to pass the session guard first.
 * - Origin present → must equal `new URL(req.url).origin` exactly, i.e.
 *   scheme + host + port of the request as Next.js resolved it. HTTPS and
 *   HTTP same-origin requests therefore both validate against their own
 *   scheme; an `http://` origin against an `https://` deployment is
 *   rejected, and vice versa.
 * - `Origin: null` (sandboxed iframes, data: pages, file://) never equals a
 *   concrete origin → rejected.
 * - `X-Forwarded-Host` / `X-Forwarded-Proto` are deliberately ignored:
 *   with no verified trusted-proxy chain they are client-spoofable
 *   (ADR-005 stance). A reverse proxy that terminates TLS or rewrites Host
 *   must make the app see the final scheme/host in `req.url` (proxy_set_header
 *   / X-Forwarded handling at the proxy), not via trusting headers here.
 * - Behind a reverse proxy Next.js resolves `req.url` from its own bind
 *   address (for example https://localhost:3000), never the public host. The
 *   operator therefore names the public address in `APP_ORIGIN` (server .env,
 *   e.g. `APP_ORIGIN=https://ims.example.com`, comma-separated for several).
 *   That value is a server-side trust anchor the client cannot change.
 */
export function configuredAppOrigins(env: Record<string, string | undefined> = process.env): string[] {
  return (env.APP_ORIGIN ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean)
    .flatMap((v) => {
      try {
        const u = new URL(v);
        return u.protocol === "https:" || u.protocol === "http:" ? [u.origin] : [];
      } catch {
        return [];
      }
    });
}

function trustedOrigins(req: Request): Set<string> | null {
  let own: string;
  try {
    own = new URL(req.url).origin;
  } catch {
    return null;
  }
  return new Set([own, ...configuredAppOrigins()]);
}

export function requestOriginIsTrusted(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (origin === null) return true;
  const trusted = trustedOrigins(req);
  return trusted !== null && trusted.has(origin);
}

/**
 * Stricter Origin/Referer gate for file-upload mutations. Browsers that omit
 * Origin on some navigations still send Referer; a cross-origin Referer must
 * therefore never unlock a state-changing upload. Forwarded headers stay
 * ignored (ADR-005): only the request's own resolved origin is trusted.
 */
export function requestUploadOriginIsTrusted(req: Request): boolean {
  if (!requestOriginIsTrusted(req)) return false;
  const referer = req.headers.get("referer");
  if (referer === null) return true;
  try {
    return trustedOrigins(req)?.has(new URL(referer).origin) === true;
  } catch {
    return false;
  }
}

/**
 * Exact multipart media type check. Rejects look-alikes and missing boundary
 * before any body bytes are read.
 */
export function contentTypeIsMultipartFormData(req: Request): boolean {
  const ct = req.headers.get("content-type");
  if (ct === null) return false;
  const segments = ct.split(";");
  if (segments[0]!.trim().toLowerCase() !== "multipart/form-data") return false;
  return segments.slice(1).some((segment) => {
    const eq = segment.indexOf("=");
    return eq > 0 && segment.slice(0, eq).trim().toLowerCase() === "boundary" && segment.slice(eq + 1).trim().length > 0;
  });
}

/**
 * Reads a multipart body through the shared streaming byte cap and only then
 * hands the bounded bytes to the platform FormData parser. Content-Length is
 * ignored; an oversized stream is cancelled mid-read instead of drained.
 */
export async function readMultipartFormDataLimited(
  req: Request,
): Promise<{ ok: true; formData: FormData } | { ok: false; status: number; error: string }> {
  if (!contentTypeIsMultipartFormData(req)) {
    return { ok: false, status: 400, error: "Content-Type must be multipart/form-data." };
  }
  const raw = await readBodyLimited(req, REQUEST_BODY_LIMITS.upload);
  if (raw.tooLarge) {
    return { ok: false, status: 413, error: "Uploaded file is too large." };
  }
  try {
    const contentType = req.headers.get("content-type") ?? "multipart/form-data";
    const bounded = new Request(req.url, {
      method: "POST",
      headers: { "content-type": contentType },
      body: new Blob([raw.bytes as BlobPart], { type: contentType }),
    });
    return { ok: true, formData: await bounded.formData() };
  } catch {
    return { ok: false, status: 400, error: "Invalid multipart upload." };
  }
}

/**
 * Strict Content-Type check: the media type must be exactly
 * `application/json`, with legitimate RFC 2045 parameters allowed.
 *
 * Deliberately REJECTS look-alikes that a substring test would accept
 * (`application/jsonx`, `text/application/json`, `application/json-seq`,
 * `text/json`, …) and a missing Content-Type entirely. Malformed
 * parameter segments (empty segment, missing name/value) are rejected:
 * this is a SMALL, documented grammar check for these endpoints, not a
 * general MIME parser — it fails closed on anything outside it.
 */
export function contentTypeIsJson(req: Request): boolean {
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
 * Reads the request body as a stream, enforcing the byte cap as bytes
 * arrive. Returns `{ tooLarge: true, bytes }` after cancelling the
 * reader (the connection should not be drained of the flood), or the raw
 * bytes. Requests without a body are empty, not an error.
 */
export async function readBodyLimited(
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
          await reader.cancel().catch(() => undefined);
          return { tooLarge: true, bytes: total };
        }
        chunks.push(value);
      }
    }
  } finally {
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

/** Safe JSON parse: `null` body/empty text/invalid JSON all → null. */
export function safeJsonParse(text: string): unknown | null {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * The full Phase 2.9 mutation precondition chain, in fixed order:
 *   1. Same-origin gate (a present Origin must equal `new URL(req.url).origin`).
 *   2. Exact `application/json` Content-Type, BEFORE any body work.
 *   3. Streamed body read capped at `limit` bytes (Content-Length ignored).
 *   4. Safe JSON parse into an object.
 * Every failure is a controlled status (403/400/413) with a generic message.
 * Authorization is deliberately NOT inside this helper: routes that need an
 * auth-first ordering (save, password, clear) call `sessionUser()` BEFORE
 * this, so rejected callers never trigger body reads.
 */
export async function readJsonBody(
  req: Request,
  limit: number,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  if (!requestOriginIsTrusted(req)) {
    return { ok: false, status: 403, error: "Cross-origin request rejected." };
  }
  if (!contentTypeIsJson(req)) {
    return { ok: false, status: 400, error: "Content-Type must be application/json." };
  }

  const raw = await readBodyLimited(req, limit);
  if (raw.tooLarge) {
    return { ok: false, status: 413, error: "Request body too large." };
  }
  if (raw.bytes.byteLength === 0) {
    return { ok: false, status: 400, error: "Missing JSON body." };
  }
  const parsed = safeJsonParse(new TextDecoder().decode(raw.bytes));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, status: 400, error: "Invalid JSON." };
  }
  return { ok: true, body: parsed as Record<string, unknown> };
}
