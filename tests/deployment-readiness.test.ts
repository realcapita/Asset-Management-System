import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { PROTECTED_DATABASE_NAMES, assertDisposableDatabaseName } from "../lib/pg-env.ts";

const read = (file: string) => fs.readFileSync(file, "utf8");

test("private system: noindex header, robots meta and robots.txt", async () => {
  assert.match(read("next.config.ts"), /key: "X-Robots-Tag", value: "noindex, nofollow, noarchive, nosnippet"/);
  assert.match(read("app/layout.tsx"), /robots: \{ index: false, follow: false/);
  const robots = (await import("../app/robots.ts")).default();
  assert.deepEqual(robots.rules, [{ userAgent: "*", disallow: "/" }]);
});

test("demo, owner and handover databases are never test targets", () => {
  for (const name of ["real_capital_ims_demo", "real_capital_ims_owner", "real_capital_ims_handover"]) {
    assert.ok(PROTECTED_DATABASE_NAMES.has(name), `${name} must be protected`);
    assert.throws(() => assertDisposableDatabaseName(name), /protected/i);
  }
  const demo = read("scripts/run-demo.mjs");
  assert.match(demo, /const DEMO_DB = "real_capital_ims_demo";/);
  assert.match(demo, /path.join\(DATA, "uploads-demo-db"\)/, "demo uses its own uploads folder");
});

test("restore never overwrites silently and refuses the handover database", () => {
  const restore = read("scripts/restore.mjs");
  assert.match(restore, /already exists\. Use --replace/);
  assert.match(restore, /RENAME TO/, "--replace keeps the old database under a new name");
  assert.match(restore, /before-restore-/, "old uploads are renamed, not deleted");
  assert.doesNotMatch(restore, /rmSync|DROP DATABASE/, "restore must not delete data");
  assert.match(read("scripts/backup-lib.mjs"), /NEVER_RESTORE_INTO = new Set\(\["real_capital_ims_handover"/);
});

test("backup tools never put the password on the command line", () => {
  const lib = read("scripts/backup-lib.mjs");
  assert.match(lib, /env\.PGPASSWORD = pw/);
  assert.doesNotMatch(lib, /"--dbname"|connectionString: .*pg_dump/);
  assert.match(read("scripts/backup.mjs"), /--snapshot=/, "counts and dump come from one snapshot");
});

test("handover zip excludes secrets, data and build output", () => {
  const zip = read("scripts/make-handover-zip.mjs");
  assert.match(zip, /git", \["archive"/);
  for (const part of ["node_modules", "\\.next", "data", "backups", "\\.git", "\\.env"]) {
    assert.ok(zip.includes(part), `zip check covers ${part}`);
  }
});

test("setup code is documented and required for production setup", () => {
  assert.match(read(".env.example"), /^# SETUP_CODE=$/m);
  assert.match(read("DEPLOYMENT.md"), /SETUP_CODE=/);
  assert.match(read("app/components/AuthGate.tsx"), /id="setup-code"/);
});

test("behind a reverse proxy only APP_ORIGIN (server .env) is trusted, never forwarded headers", async () => {
  const { configuredAppOrigins, requestOriginIsTrusted, requestUploadOriginIsTrusted } = await import("../lib/request-guard.ts");
  assert.deepEqual(configuredAppOrigins({ APP_ORIGIN: "https://ims.example.com/, http://10.0.0.5:8080 ,ftp://x, not a url" }), ["https://ims.example.com", "http://10.0.0.5:8080"]);
  assert.deepEqual(configuredAppOrigins({}), []);

  // Next.js behind nginx resolves req.url from its own bind address.
  const req = (origin: string | null, referer?: string) => new Request("https://localhost:3000/api/db", {
    method: "PUT",
    headers: {
      ...(origin === null ? {} : { origin }),
      ...(referer ? { referer } : {}),
      "x-forwarded-host": "evil.example.org",
      "x-forwarded-proto": "https",
    },
  });
  const saved = process.env.APP_ORIGIN;
  try {
    delete process.env.APP_ORIGIN;
    assert.equal(requestOriginIsTrusted(req("https://ims.example.com")), false, "without APP_ORIGIN the public host is unknown");
    process.env.APP_ORIGIN = "https://ims.example.com";
    assert.equal(requestOriginIsTrusted(req("https://ims.example.com")), true);
    assert.equal(requestOriginIsTrusted(req("http://ims.example.com")), false, "scheme must match");
    assert.equal(requestOriginIsTrusted(req("https://evil.example.org")), false, "X-Forwarded-Host is not trusted");
    assert.equal(requestOriginIsTrusted(req("null")), false);
    assert.equal(requestOriginIsTrusted(req("https://localhost:3000")), true, "the request's own origin still works");
    assert.equal(requestUploadOriginIsTrusted(req("https://ims.example.com", "https://ims.example.com/inventory")), true);
    assert.equal(requestUploadOriginIsTrusted(req(null, "https://evil.example.org/x")), false);
  } finally {
    if (saved === undefined) delete process.env.APP_ORIGIN; else process.env.APP_ORIGIN = saved;
  }
});

test("npm test never writes into the real uploads folder", () => {
  const runner = read("scripts/test-all.mjs");
  assert.match(runner, /fs\.mkdtempSync\(path\.join\(os\.tmpdir\(\), "real-capita-ims-test-uploads-"\)\)/);
  assert.match(runner, /IMS_UPLOAD_DIR: testUploads,/);
  assert.match(read("scripts/run-browser-e2e.mjs"), /IMS_UPLOAD_DIR: UPLOADS,/, "browser tests use their own temporary folder");
});
