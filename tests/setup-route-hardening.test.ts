import test from "node:test";
import assert from "node:assert/strict";
import {
  handleSetupRequest,
  SETUP_BODY_MAX_BYTES,
  SETUP_FALLBACK_CLIENT_KEY,
  type SetupHandlerDeps,
} from "../lib/setup-route.ts";
import type { SetupBody, SetupLogEntry } from "../lib/setup.ts";

// PostgreSQL-compatible restoration of the deleted setup-route hardening tests.
// The handler is database-free when its dependencies are injected, so these
// tests exercise the real request path without opening any database.

type RunCall = { body: SetupBody; clientKey: string };
type RunResult = { status: number; body: Record<string, unknown> };

type Harness = {
  deps: SetupHandlerDeps;
  checks: string[];
  failures: string[];
  successes: string[];
  runs: RunCall[];
  logs: SetupLogEntry[];
};

const SECRET = "SECRET-SetupRoute-Do-Not-Log";

function makeHarness(init: {
  allowed?: boolean;
  checkError?: Error;
  run?: (body: SetupBody, clientKey: string) => RunResult | Promise<RunResult>;
  withoutBackend?: boolean;
} = {}): Harness {
  const checks: string[] = [];
  const failures: string[] = [];
  const successes: string[] = [];
  const runs: RunCall[] = [];
  const logs: SetupLogEntry[] = [];
  const deps: SetupHandlerDeps = {
    limiter: {
      async check(key) {
        checks.push(key);
        if (init.checkError) throw init.checkError;
        return { allowed: init.allowed !== false };
      },
      async failure(key) { failures.push(key); },
      async success(key) { successes.push(key); },
    },
    log: (entry) => { logs.push(entry); },
    startSession: async () => {},
    clientKeyOf: () => SETUP_FALLBACK_CLIENT_KEY,
  };
  if (!init.withoutBackend) {
    deps.postgres = {
      async run(body, clientKey) {
        runs.push({ body, clientKey });
        return init.run ? await init.run(body, clientKey) : { status: 200, body: { ok: true } };
      },
    };
  }
  return { deps, checks, failures, successes, runs, logs };
}

function request(body: BodyInit | null, headers: Record<string, string> = {}): Request {
  const init: RequestInit & { duplex?: string } = {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
    duplex: "half",
  };
  return new Request("https://example.test/api/auth/setup", init);
}

function identityFragment(): string {
  return '"companyName":"Real Capital","fullName":"Owner Name","username":"owner","email":"owner@example.test"';
}

function validBody(password = "ValidPassw0rd!"): string {
  return "{" + identityFragment() + ',"password":' + JSON.stringify(password) + ',"state":"ignored"}';
}

/** Builds a shape-valid JSON body whose UTF-8 byte length is exactly targetBytes. */
function paddedBody(targetBytes: number, multibyte = false): string {
  const prefix = '{"pad":"';
  const suffix = '",' + identityFragment() + ',"password":"p"}';
  const unit = multibyte ? "é" : "a"; // é is 2 UTF-8 bytes
  const unitBytes = Buffer.byteLength(unit, "utf8");
  const overhead = Buffer.byteLength(prefix + suffix, "utf8");
  const count = Math.floor((targetBytes - overhead) / unitBytes);
  let body = prefix + unit.repeat(count) + suffix;
  const remaining = targetBytes - Buffer.byteLength(body, "utf8");
  if (remaining > 0) body = prefix + unit.repeat(count) + "a".repeat(remaining) + suffix;
  assert.equal(Buffer.byteLength(body, "utf8"), targetBytes);
  assert.equal(typeof JSON.parse(body), "object");
  return body;
}

test("limiter.check runs exactly once before the body is read", async () => {
  const h = makeHarness();
  let checksAtFirstRead = 0;
  let pulls = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls++;
      checksAtFirstRead = h.checks.length;
      controller.enqueue(new TextEncoder().encode(validBody()));
      controller.close();
    },
  });

  const res = await handleSetupRequest(request(stream), h.deps);
  assert.equal(res.status, 200);
  assert.equal(pulls, 1);
  assert.equal(h.checks.length, 1);
  assert.equal(checksAtFirstRead, 1, "the limiter must run before any body chunk is consumed");
  assert.equal(h.runs.length, 1);
});

test("a rate-limited request returns 429 without consuming the body", async () => {
  const h = makeHarness({ allowed: false });
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) { controller.enqueue(new TextEncoder().encode("MUST-NOT-BE-READ")); controller.close(); },
  });
  const req = request(stream);

  const res = await handleSetupRequest(req, h.deps);
  assert.equal(res.status, 429);
  assert.equal(res.body.error, "Too many attempts. Try again later.");
  assert.equal(h.checks.length, 1);
  assert.equal(h.runs.length, 0);
  assert.equal(req.bodyUsed, false, "the handler must not read the request body on 429");
  assert.equal(req.body?.locked ?? false, false, "the handler must not lock the body stream on 429");
});

test("strict Content-Type grammar accepts only application/json", async () => {
  const good = [
    "application/json",
    "APPLICATION/JSON",
    " application/json ",
    "application/json; charset=utf-8",
    "application/json;charset=UTF-8",
    'application/json; foo="bar"',
    "application/json; token=a=b",
  ];
  for (const ct of good) {
    const h = makeHarness();
    const res = await handleSetupRequest(request(validBody(), { "content-type": ct }), h.deps);
    assert.equal(res.status, 200, `content-type ${ct} must be accepted`);
  }

  const bad = [
    "application/jsonx",
    "text/application/json",
    "application/json-seq",
    "text/json",
    "application/json;",
    "application/json; charset",
    "application/json; charset=",
    "application/json; =utf-8",
    "application/json;;",
    "application/vnd.api+json",
    "text/plain",
  ];
  for (const ct of bad) {
    const h = makeHarness();
    const res = await handleSetupRequest(request(validBody(), { "content-type": ct }), h.deps);
    assert.equal(res.status, 400, `content-type ${ct} must be rejected`);
    assert.equal(res.body.error, "Content-Type must be application/json.");
    assert.equal(h.runs.length, 0);
  }

  const missing = makeHarness();
  const noHeader = new Request("https://example.test/api/auth/setup", {
    method: "POST",
    body: validBody(),
  });
  assert.equal((await handleSetupRequest(noHeader, missing.deps)).status, 400);
});

test("the 64 KB cap is byte-accurate for ASCII and multibyte UTF-8", async () => {
  for (const multibyte of [false, true]) {
    const accepted = makeHarness();
    const exact = paddedBody(SETUP_BODY_MAX_BYTES, multibyte);
    assert.equal(Buffer.byteLength(exact, "utf8"), SETUP_BODY_MAX_BYTES);
    assert.equal((await handleSetupRequest(request(exact), accepted.deps)).status, 200);

    const rejected = makeHarness();
    const overflow = paddedBody(SETUP_BODY_MAX_BYTES + 1, multibyte);
    assert.equal(Buffer.byteLength(overflow, "utf8"), SETUP_BODY_MAX_BYTES + 1);
    const res = await handleSetupRequest(request(overflow), rejected.deps);
    assert.equal(res.status, 413);
    assert.deepEqual(res.body, { error: "Request body too large." });
    assert.equal(rejected.runs.length, 0);
  }

  // Character count must not be mistaken for byte count.
  const h = makeHarness();
  const manyBytesFewChars = '{"pad":"' + "é".repeat(40_000) + '","companyName":"C","password":"p"}';
  assert.ok(Buffer.byteLength(manyBytesFewChars, "utf8") > SETUP_BODY_MAX_BYTES);
  assert.ok(manyBytesFewChars.length < SETUP_BODY_MAX_BYTES);
  assert.equal((await handleSetupRequest(request(manyBytesFewChars), h.deps)).status, 413);
});

test("an oversized stream is cancelled promptly and exposes no internals", async () => {
  const h = makeHarness();
  let cancelCalls = 0;
  let pulls = 0;
  const chunk = new Uint8Array(16 * 1024).fill(97);
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) { pulls++; controller.enqueue(chunk); },
    cancel() { cancelCalls++; },
  });
  const req = request(stream);

  const res = await handleSetupRequest(req, h.deps);
  assert.equal(res.status, 413);
  assert.equal(req.bodyUsed, true);
  assert.ok(cancelCalls >= 1, "reader.cancel() must be observable on the stream");
  assert.ok(pulls <= 6, `the handler must stop after the cap (pulled ${pulls} chunks)`);
  assert.equal(h.runs.length, 0);
});

test("malformed, empty and wrong-shape payloads return 400 without invoking setup", async () => {
  const cases = [
    "",
    "{broken",
    "[]",
    JSON.stringify({ state: "ignored" }),
    JSON.stringify({ password: "ValidPassw0rd!" }),
  ];
  for (const body of cases) {
    const h = makeHarness();
    const res = await handleSetupRequest(request(body), h.deps);
    assert.equal(res.status, 400, `body ${JSON.stringify(body).slice(0, 40)} must be rejected`);
    assert.equal(h.runs.length, 0);
  }
});

test("limiter storage failure and missing backend fail closed as 503", async () => {
  const storage = makeHarness({ checkError: new Error("setup_limits unavailable") });
  const res1 = await handleSetupRequest(request(validBody()), storage.deps);
  assert.equal(res1.status, 503);
  assert.deepEqual(res1.body, { error: "Service temporarily unavailable." });
  assert.equal(storage.runs.length, 0);
  assert.equal(storage.checks.length, 1);

  const missing = makeHarness({ withoutBackend: true });
  const res2 = await handleSetupRequest(request(validBody()), missing.deps);
  assert.equal(res2.status, 503);
  assert.equal(res2.body.error, "Setup backend unavailable.");
});

test("service statuses are mapped unchanged and stream failures stay generic", async () => {
  for (const status of [200, 400, 401, 409, 500]) {
    const h = makeHarness({ run: () => ({ status, body: status === 200 ? { ok: true } : { error: `mapped-${status}` } }) });
    const res = await handleSetupRequest(request(validBody()), h.deps);
    assert.equal(res.status, status);
    assert.equal(h.checks.length, 1);
    assert.equal(h.runs.length, 1);
  }

  const h = makeHarness();
  let enqueued = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!enqueued) {
        enqueued = true;
        controller.enqueue(new TextEncoder().encode("x"));
        return;
      }
      throw new Error(`socket reset ${SECRET}`);
    },
  });
  const res = await handleSetupRequest(request(stream), h.deps);
  assert.equal(res.status, 500);
  assert.deepEqual(res.body, { error: "Internal server error." });
  assert.equal(h.runs.length, 0);
  assert.ok(!JSON.stringify(h.logs).includes(SECRET), "logs must not carry raw stream error internals");
});

test("the rate-limit key reaches both the limiter and the setup service", async () => {
  const h = makeHarness();
  h.deps.clientKeyOf = () => "tenant-key-42";

  const res = await handleSetupRequest(request(validBody(SECRET)), h.deps);
  assert.equal(res.status, 200);
  assert.deepEqual(h.checks, ["tenant-key-42"]);
  assert.deepEqual(h.runs.map((r) => r.clientKey), ["tenant-key-42"]);
  assert.equal(h.failures.length, 0);
  assert.equal(h.successes.length, 0, "the route owns check(); the service owns success()");
});

test("a service exception returns a safe 500 and logs no secrets, SQL, tokens or keys", async () => {
  const h = makeHarness({
    run: () => {
      throw new Error(`boom sql=SELECT * FROM credentials password=hunter2 token=tok-abc ${SECRET}`);
    },
  });
  h.deps.clientKeyOf = () => "tenant-key-42";

  const res = await handleSetupRequest(request(validBody(SECRET)), h.deps);
  assert.equal(res.status, 500);
  assert.deepEqual(res.body, { error: "Internal server error." });

  const logged = JSON.stringify(h.logs);
  for (const leaked of ["boom sql=", "password=hunter2", "token=tok-abc", SECRET, "tenant-key-42", "\n at "]) {
    assert.ok(!logged.includes(leaked), `logs must not contain ${JSON.stringify(leaked)}`);
  }
  assert.deepEqual(h.logs, [{ level: "error", event: "setup_request_failed", reason: "Error" }]);
});

test("a limiter failure logs only the error class, never the raw exception internals", async () => {
  const h = makeHarness({
    checkError: new Error(
      `limiter unavailable sql=SELECT * FROM credentials password=hunter2 token=tok-abc ${SECRET}`,
    ),
  });

  const res = await handleSetupRequest(request(validBody()), h.deps);
  assert.equal(res.status, 503);
  assert.deepEqual(res.body, { error: "Service temporarily unavailable." });

  const logged = JSON.stringify(h.logs);
  for (const leaked of [
    "limiter unavailable",
    "sql=SELECT * FROM credentials",
    "password=hunter2",
    "token=tok-abc",
    SECRET,
  ]) {
    assert.ok(!logged.includes(leaked), `limiter logs must not contain ${JSON.stringify(leaked)}`);
  }
  assert.deepEqual(h.logs, [{ level: "error", event: "limiter_unavailable", reason: "Error" }]);
});
