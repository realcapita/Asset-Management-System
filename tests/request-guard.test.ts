import { test } from "node:test";
import assert from "node:assert/strict";
import {
  REQUEST_BODY_LIMITS,
  contentTypeIsJson,
  readBodyLimited,
  readJsonBody,
  requestOriginIsTrusted,
  safeJsonParse,
} from "../lib/request-guard.ts";

// Phase 2.9 — pure-logic tests for the shared request-hardening module.
// lib/request-guard.ts has NO imports (no lib/db.ts, no next/headers), so it
// executes directly here against the real code, with synthetic Request objects.

const req = (url: string, init: RequestInit = {}) => new Request(url, init);

// duplex: "half" is required by the fetch spec whenever a stream body is used;
// string/Uint8Array bodies ignore it. The installed @types/node lacks the
// field, so the init type is widened locally (same pattern as
// tests/setup-route.test.ts).
const streamReq = (url: string, body: BodyInit, init: RequestInit & { duplex?: string } = {}) =>
  new Request(url, { method: "POST", body, duplex: "half", ...init });

/* ---- 1. Same-origin / CSRF gate ---- */

test("origin gate: absent Origin is allowed (curl, server-to-server, same-origin fetch)", () => {
  const r = req("https://app.test/api/db", { method: "POST" });
  assert.equal(r.headers.get("origin"), null);
  assert.equal(requestOriginIsTrusted(r), true);
});

test("origin gate: same-origin HTTPS request is allowed", () => {
  const r = req("https://app.test/api/db", { method: "POST", headers: { origin: "https://app.test" } });
  assert.equal(requestOriginIsTrusted(r), true);
});

test("origin gate: same-origin HTTP request is allowed", () => {
  const r = req("http://app.test/api/db", { method: "POST", headers: { origin: "http://app.test" } });
  assert.equal(requestOriginIsTrusted(r), true);
});

test("origin gate: Origin with a different scheme is rejected (http vs https)", () => {
  const r = req("https://app.test/api/db", { method: "POST", headers: { origin: "http://app.test" } });
  assert.equal(requestOriginIsTrusted(r), false);
});

test("origin gate: attacker origin is rejected", () => {
  const r = req("https://app.test/api/db", { method: "POST", headers: { origin: "https://evil.example" } });
  assert.equal(requestOriginIsTrusted(r), false);
});

test("origin gate: subdomain spoof is rejected (evil.app.test != app.test)", () => {
  const r = req("https://app.test/api/db", { method: "POST", headers: { origin: "https://evil.app.test" } });
  assert.equal(requestOriginIsTrusted(r), false);
});

test("origin gate: same host but different port is rejected", () => {
  const r = req("https://app.test:8443/api/db", { method: "POST", headers: { origin: "https://app.test" } });
  assert.equal(requestOriginIsTrusted(r), false);
});

test("origin gate: matching port is allowed", () => {
  const r = req("https://app.test:8443/api/db", { method: "POST", headers: { origin: "https://app.test:8443" } });
  assert.equal(requestOriginIsTrusted(r), true);
});

test("origin gate: literal Origin: null is rejected", () => {
  const r = req("https://app.test/api/db", { method: "POST", headers: { origin: "null" } });
  assert.equal(requestOriginIsTrusted(r), false, "sandboxed/data: contexts send 'null', never a concrete origin");
});

test("origin gate: malformed Origin values are rejected", () => {
  for (const origin of ["https://", "://app.test", "https://app test", "not a url", "https://", ""]) {
    const r = req("https://app.test/api/db", { method: "POST", headers: { origin } });
    assert.equal(requestOriginIsTrusted(r), false, `malformed Origin must be rejected: ${JSON.stringify(origin)}`);
  }
});

test("origin gate: an unparseable request URL rejects rather than throwing", () => {
  // The guard derives the expected origin from req.url. A malformed URL must
  // fail closed (false), never crash the request.
  const bad = { url: "not-a-url", headers: { get: () => "https://app.test" } } as unknown as Request;
  assert.equal(requestOriginIsTrusted(bad), false);
});

test("origin gate: forwarded headers are never consulted (no invented trust anchor)", () => {
  // Even with X-Forwarded-Host/X-Forwarded-Proto set by the client, the
  // decision must depend only on Origin vs the request URL.
  const r = req("https://app.test/api/db", {
    method: "POST",
    headers: {
      origin: "https://evil.example",
      "x-forwarded-host": "app.test",
      "x-forwarded-proto": "https",
      "x-real-ip": "10.0.0.1",
    },
  });
  assert.equal(requestOriginIsTrusted(r), false, "spoofed forwarded headers must not whitelist an attacker origin");
});

/* ---- 2. Content-Type gate ---- */

test("content-type: exact application/json is accepted", () => {
  assert.equal(contentTypeIsJson(req("https://x.test", { headers: { "content-type": "application/json" } })), true);
});

test("content-type: application/json with charset parameter is accepted", () => {
  assert.equal(
    contentTypeIsJson(req("https://x.test", { headers: { "content-type": "application/json; charset=utf-8" } })),
    true,
  );
});

test("content-type: missing Content-Type is rejected", () => {
  assert.equal(contentTypeIsJson(req("https://x.test")), false);
});

test("content-type: look-alike media types are rejected", () => {
  for (const ct of [
    "application/jsonx",
    "text/application/json",
    "application/json-seq",
    "text/json",
    "application/json; charset",
    "application/json;",
    "application/json; ; charset=utf-8",
    "application/json; =utf-8",
    "application/json; charset=",
  ]) {
    assert.equal(contentTypeIsJson(req("https://x.test", { headers: { "content-type": ct } })), false, `must reject: ${ct}`);
  }
});

test("content-type: media type comparison is case-insensitive (application/JSON is accepted)", () => {
  // RFC 2045 media types are case-insensitive; the setup-route gate agrees.
  assert.equal(contentTypeIsJson(req("https://x.test", { headers: { "content-type": "application/JSON" } })), true);
  assert.equal(contentTypeIsJson(req("https://x.test", { headers: { "content-type": "Application/JSON; Charset=UTF-8" } })), true);
});

/* ---- 3. Streamed body size limit ---- */

test("body limits: per-endpoint constants are the documented sizes", () => {
  assert.equal(REQUEST_BODY_LIMITS.authSmall, 8 * 1024);
  assert.equal(REQUEST_BODY_LIMITS.setup, 64 * 1024);
  assert.equal(REQUEST_BODY_LIMITS.save, 12 * 1024 * 1024);
});

test("body cap: a body at exactly the limit is accepted", async () => {
  const limit = REQUEST_BODY_LIMITS.authSmall;
  const bytes = new Uint8Array(limit).fill(0x61);
  const r = streamReq("https://x.test", bytes);
  const out = await readBodyLimited(r, limit);
  assert.equal(out.tooLarge, false);
  if (!out.tooLarge) assert.equal(out.bytes.byteLength, limit);
});

test("body cap: one byte over the limit is rejected and the reader cancelled", async () => {
  const limit = REQUEST_BODY_LIMITS.authSmall;
  const bytes = new Uint8Array(limit + 1).fill(0x61);
  const r = streamReq("https://x.test", bytes);
  const out = await readBodyLimited(r, limit);
  assert.equal(out.tooLarge, true);
  if (out.tooLarge) assert.ok(out.bytes > limit, "reported byte count must exceed the cap");
});

test("body cap: a chunked stream with NO Content-Length is still cut off mid-read", async () => {
  // A stream that keeps producing chunks forever. The cap must fire while
  // reading, not after; the reader must be cancelled so the loop terminates.
  let produced = 0;
  const endless = new ReadableStream<Uint8Array>({
    pull(controller) {
      produced += 1;
      if (produced > 10_000) throw new Error("cap never fired — stream was drained past the limit");
      controller.enqueue(new Uint8Array(1024)); // 1 KB chunks
    },
  });
  const r = streamReq("https://x.test", endless);
  const out = await readBodyLimited(r, REQUEST_BODY_LIMITS.authSmall);
  assert.equal(out.tooLarge, true, "an endless stream must be cut off, never fully read");
  assert.ok(out.bytes > REQUEST_BODY_LIMITS.authSmall);
  assert.ok(produced <= 9, "cap fired after ~8 KB, not after draining the stream");
});

test("body cap: an UNDER-reported Content-Length does not bypass the streamed cap", async () => {
  // The header claims 10 bytes; the stream actually delivers 64 KB + 1.
  // The cap must count ACTUAL streamed bytes, not the declared length.
  const limit = REQUEST_BODY_LIMITS.authSmall;
  const bytes = new Uint8Array(limit + 1).fill(0x61);
  const r = streamReq("https://x.test", bytes, { headers: { "content-length": "10" } });
  const out = await readBodyLimited(r, limit);
  assert.equal(out.tooLarge, true, "under-reported Content-Length must not bypass the streamed cap");
});

test("body cap: an OVER-reported Content-Length does not reject a small valid body", async () => {
  const limit = REQUEST_BODY_LIMITS.authSmall;
  const r = streamReq("https://x.test", JSON.stringify({ a: 1 }), { headers: { "content-length": "999999" } });
  const out = await readBodyLimited(r, limit);
  assert.equal(out.tooLarge, false, "over-reported Content-Length must not reject a small body");
});

test("body cap: an empty body is fine (zero bytes, not an error)", async () => {
  const r = req("https://x.test", { method: "POST" });
  const out = await readBodyLimited(r, REQUEST_BODY_LIMITS.authSmall);
  assert.equal(out.tooLarge, false);
  if (!out.tooLarge) assert.equal(out.bytes.byteLength, 0);
});

test("body cap: multi-chunk bodies are reassembled byte-for-byte", async () => {
  const text = JSON.stringify({ state: "{}", version: 1 });
  const r = streamReq("https://x.test", text);
  const out = await readBodyLimited(r, REQUEST_BODY_LIMITS.authSmall);
  assert.equal(out.tooLarge, false);
  if (!out.tooLarge) assert.equal(new TextDecoder().decode(out.bytes), text);
});

test("body cap: a stream read error propagates as a rejection (fail closed upstream)", async () => {
  const broken = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(16));
      controller.error(new Error("stream failure"));
    },
  });
  const r = streamReq("https://x.test", broken);
  await assert.rejects(() => readBodyLimited(r, REQUEST_BODY_LIMITS.authSmall), /stream failure/);
});

/* ---- 4. Safe JSON parse ---- */

test("safeJsonParse: valid objects, arrays, scalars and null parse; invalid/empty do not throw", () => {
  assert.deepEqual(safeJsonParse('{"a":1}'), { a: 1 });
  assert.deepEqual(safeJsonParse("[1,2]"), [1, 2]);
  assert.equal(safeJsonParse("null"), null);
  assert.equal(safeJsonParse("42"), 42);
  assert.equal(safeJsonParse(""), null);
  assert.equal(safeJsonParse("{"), null);
  assert.equal(safeJsonParse("not json"), null);
  assert.equal(safeJsonParse('{"a":}'), null);
});

/* ---- 5. readJsonBody full chain ---- */

test("readJsonBody: valid same-origin JSON returns the parsed object", async () => {
  const r = req("https://app.test/login", {
    method: "POST",
    headers: { origin: "https://app.test", "content-type": "application/json" },
    body: JSON.stringify({ userId: "u-1", password: "secret-password" }),
  });
  const out = await readJsonBody(r, REQUEST_BODY_LIMITS.authSmall);
  assert.equal(out.ok, true);
  if (out.ok) assert.deepEqual(out.body, { userId: "u-1", password: "secret-password" });
});

test("readJsonBody: cross-origin request -> 403 before content-type/body work", async () => {
  const r = req("https://app.test/login", {
    method: "POST",
    headers: { origin: "https://evil.example", "content-type": "text/plain" },
    body: "not json",
  });
  const out = await readJsonBody(r, REQUEST_BODY_LIMITS.authSmall);
  assert.equal(out.ok, false);
  if (!out.ok) {
    assert.equal(out.status, 403);
    assert.equal(out.error, "Cross-origin request rejected.");
  }
});

test("readJsonBody: wrong content-type -> 400, no body read", async () => {
  const r = streamReq("https://app.test/login", "not json", { headers: { "content-type": "text/plain" } });
  const out = await readJsonBody(r, REQUEST_BODY_LIMITS.authSmall);
  assert.equal(out.ok, false);
  if (!out.ok) assert.equal(out.status, 400);
});

test("readJsonBody: oversized body -> 413", async () => {
  const bytes = new Uint8Array(REQUEST_BODY_LIMITS.authSmall + 1).fill(0x61);
  const r = streamReq("https://app.test/login", bytes, { headers: { "content-type": "application/json" } });
  const out = await readJsonBody(r, REQUEST_BODY_LIMITS.authSmall);
  assert.equal(out.ok, false);
  if (!out.ok) assert.equal(out.status, 413);
});

test("readJsonBody: empty body -> 400 Missing JSON body", async () => {
  const r = req("https://app.test/login", {
    method: "POST",
    headers: { origin: "https://app.test", "content-type": "application/json" },
  });
  const out = await readJsonBody(r, REQUEST_BODY_LIMITS.authSmall);
  assert.equal(out.ok, false);
  if (!out.ok) assert.equal(out.status, 400);
});

test("readJsonBody: malformed JSON -> 400 Invalid JSON", async () => {
  const r = streamReq("https://app.test/login", "{not json", { headers: { "content-type": "application/json" } });
  const out = await readJsonBody(r, REQUEST_BODY_LIMITS.authSmall);
  assert.equal(out.ok, false);
  if (!out.ok) assert.equal(out.status, 400);
});

test("readJsonBody: JSON array top level -> 400 (objects only)", async () => {
  const r = streamReq("https://app.test/login", "[1,2]", { headers: { "content-type": "application/json" } });
  const out = await readJsonBody(r, REQUEST_BODY_LIMITS.authSmall);
  assert.equal(out.ok, false);
  if (!out.ok) assert.equal(out.status, 400);
});

test("readJsonBody: a body stream that fails during reading rejects (fail closed upstream)", async () => {
  const broken = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(16));
      controller.error(new Error("stream failure"));
    },
  });
  const r = streamReq("https://app.test/login", broken, { headers: { origin: "https://app.test", "content-type": "application/json" } });
  await assert.rejects(() => readJsonBody(r, REQUEST_BODY_LIMITS.authSmall), /stream failure/);
});
