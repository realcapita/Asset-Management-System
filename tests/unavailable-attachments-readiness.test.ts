import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setupPgHarness, type PgHarness } from "./pg-harness.ts";

let harness: PgHarness;
before(async () => { harness = await setupPgHarness("rcims_ho_integration_test"); });
after(async () => { await harness?.cleanup(); });

const ROUTE = fs.readFileSync(fileURLToPath(new URL("../app/api/uploads/[fileId]/route.ts", import.meta.url)), "utf8");

/* Readiness checks for unavailable attachments on a disposable PostgreSQL test DB:
 * the download/preview route and file-storage API must treat missing physical
 * files as unavailable without exposing filesystem paths or leaking server errors. */

test("isSafeStoredName rejects traversal, absolute and invalid stored names", async () => {
  const { isSafeStoredName } = await import("../lib/file-storage.ts");
  assert.equal(isSafeStoredName("../../../etc/passwd"), false);
  assert.equal(isSafeStoredName("/etc/passwd"), false);
  assert.equal(isSafeStoredName("C:\\Windows\\System32"), false);
  assert.equal(isSafeStoredName("a/b.png"), false);
  assert.equal(isSafeStoredName("with space.png"), false);
  assert.equal(isSafeStoredName(".."), false);
  assert.equal(isSafeStoredName(""), false);
});

test("filePathFor keeps extensionless UUID names inside the configured upload dir", async () => {
  const { filePathFor } = await import("../lib/file-storage.ts");
  const uploadDir = process.env.IMS_UPLOAD_DIR!;
  const extensionless = filePathFor("0df9daf3-6cee-42c1-867e-9272b5063077");
  const withExt = filePathFor("838cafd8-ea2e-4e4d-a401-36c8eec9aa47.pdf");
  assert.ok(extensionless.startsWith(uploadDir + path.sep), "extensionless UUID name must resolve inside the upload dir");
  assert.ok(withExt.startsWith(uploadDir + path.sep));
});

test("getFile returns null for metadata-present but physically unavailable attachments", async () => {
  const pg = await import("../lib/db-pg.ts");
  const { getFile } = await import("../lib/file-storage.ts");
  const id = "01155c8b-f4c0-4e21-8236-8b93058539c7";
  const now = "2026-01-01T00:00:00.000Z";
  await pg.query(
    `INSERT INTO users (id, name, role, employee_id, active, backup_access, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
    ["u-1", "Uploader", "Super Admin", "", true, true, "System", now],
  );
  await pg.query(
    `INSERT INTO uploaded_files (id, original_name, stored_name, mime_type, size, uploaded_by, uploaded_at, receipt_id, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,$7)
     ON CONFLICT (id) DO UPDATE SET stored_name=EXCLUDED.stored_name`,
    [id, "missing.png", `${id}.png`, "image/png", 58, "u-1", now],
  );
  const physical = path.join(process.env.IMS_UPLOAD_DIR!, `${id}.png`);
  if (fs.existsSync(physical)) fs.unlinkSync(physical);
  const result = await getFile(id);
  assert.equal(result, null);
});

test("the download route returns 404 (no path/error leak) for unavailable files", () => {
  assert.match(
    ROUTE,
    /if \(!result\) \{\s*return reply\(\{ error: "File not found\." \}, 404\);\s*\}/,
    "route must map missing files to 404",
  );
});

test("the uploads route exposes an authorization-aware HEAD probe", () => {
  assert.match(ROUTE, /export async function HEAD\(/, "HEAD must exist");
  assert.match(ROUTE, /await mayViewFile\(me, record\)/, "HEAD must apply the shared authorization check");
  assert.match(ROUTE, /if \(result\) return new NextResponse\(null, \{ status: 200 \}\);[\s\S]{0,120}return new NextResponse\(null, \{ status: 410 \}\);/, "known-but-missing must be 410");
  assert.match(ROUTE, /return new NextResponse\(null, \{ status: 404 \}\);/, "unknown or unauthorized must be 404");
});

test("the uploads route is robust to files deleted between getFile and readFile", () => {
  assert.match(
    ROUTE,
    /try \{\s*const buffer = fs\.readFileSync\(result\.filePath\);\s*return new NextResponse\(buffer,[\s\S]*?\}\);\s*\} catch \{\s*return reply\(\{ error: "File not found\." \}, 404\);\s*\}/,
    "GET must catch read errors and return a safe 404",
  );
});

test("the db route exposes an attachments-diagnostics action (read-only, count-only)", () => {
  const dbRoute = fs.readFileSync(fileURLToPath(new URL("../app/api/db/route.ts", import.meta.url)), "utf8");
  assert.match(dbRoute, /action === "attachments-diagnostics"/);
  assert.match(dbRoute, /missingPhysical/);
  assert.match(dbRoute, /orphanReceipts/);
});

test("the receivings history shows a Missing badge for challenge-images with no physical file", () => {
  const invRoute = fs.readFileSync(fileURLToPath(new URL("../app/components/InventoryManagement.tsx", import.meta.url)), "utf8");
  assert.match(invRoute, /missing\.has\(r\.challanImage\)[\s\S]{0,200}file missing/);
});

test("openAttachment probes availability with HEAD before opening a window", () => {
  const uploadRoute = fs.readFileSync(fileURLToPath(new URL("../app/components/ImageUpload.tsx", import.meta.url)), "utf8");
  assert.match(uploadRoute, /fetch\(fileViewUrl\(value\), \{ method: "HEAD" \}\)/);
  assert.match(uploadRoute, /status !== 200[\s\S]*?alert\("This attachment file is no longer available\."\)/);
});
