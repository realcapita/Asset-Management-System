import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { AppUser } from "../lib/inventory-ops.ts";
import { setupPgHarness, type PgHarness } from "./pg-harness.ts";

let harness: PgHarness;
let query: typeof import("../lib/db-pg.ts").query;
let detectOrphanUploads: typeof import("../lib/file-storage.ts").detectOrphanUploads;
let cleanupOrphanUploads: typeof import("../lib/file-storage.ts").cleanupOrphanUploads;
let storeFile: typeof import("../lib/file-storage.ts").storeFile;
let getFile: typeof import("../lib/file-storage.ts").getFile;
let filePathFor: typeof import("../lib/file-storage.ts").filePathFor;
let canViewReceiptAttachment: typeof import("../lib/file-storage.ts").canViewReceiptAttachment;
let isLegacyDataUrl: typeof import("../lib/file-storage.ts").isLegacyDataUrl;
let isFileId: typeof import("../lib/file-storage.ts").isFileId;

before(async () => {
  harness = await setupPgHarness("rcims_ho_integration_test");
  const pg = await import("../lib/db-pg.ts");
  query = pg.query;
  const fsMod = await import("../lib/file-storage.ts");
  detectOrphanUploads = fsMod.detectOrphanUploads;
  cleanupOrphanUploads = fsMod.cleanupOrphanUploads;
  storeFile = fsMod.storeFile;
  getFile = fsMod.getFile;
  filePathFor = fsMod.filePathFor;
  canViewReceiptAttachment = fsMod.canViewReceiptAttachment;
  isLegacyDataUrl = fsMod.isLegacyDataUrl;
  isFileId = fsMod.isFileId;
  await query(
    `INSERT INTO users (id, name, role, active, backup_access, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7),($8,$9,$10,$11,$12,$13,$14),($15,$16,$17,$18,$19,$20,$21),($22,$23,$24,$25,$26,$27,$28)
     ON CONFLICT (id) DO NOTHING`,
    [
      SA.id, SA.name, SA.role, true, true, "System", "2026-01-01T00:00:00.000Z",
      SUB.id, SUB.name, SUB.role, true, false, SA.name, "2026-01-01T00:00:00.000Z",
      MGR.id, MGR.name, MGR.role, true, false, SA.name, "2026-01-01T00:00:00.000Z",
      RCP.id, RCP.name, RCP.role, true, false, SA.name, "2026-01-01T00:00:00.000Z",
    ],
  );
});

const SA: AppUser = { id: "u-1", name: "MD / Super Admin", role: "Super Admin", employeeId: "", active: true, backupAccess: true, createdBy: "System", createdAt: "2026-01-01" };
const SUB: AppUser = { id: "u-2", name: "Sub Admin", role: "Sub Admin", employeeId: "", active: true, backupAccess: false, createdBy: "MD / Super Admin", createdAt: "2026-01-01" };
const MGR: AppUser = { id: "u-3", name: "Manager", role: "Manager", employeeId: "", active: true, backupAccess: false, createdBy: "MD / Super Admin", createdAt: "2026-01-01" };
const RCP: AppUser = { id: "u-4", name: "Receptionist", role: "Receptionist", employeeId: "", active: true, backupAccess: false, createdBy: "MD / Super Admin", createdAt: "2026-01-01" };

const testBuffer = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(50).fill(0)]);

/* ─────────────────────────────────────────────
   Orphan upload detection and cleanup
   ───────────────────────────────────────────── */

test("detectOrphanUploads finds metadata with missing receipt", async () => {
  const now = new Date().toISOString();
  await query("DELETE FROM app_state WHERE id = 1");
  await query("INSERT INTO app_state (id, json, version, updated_at) VALUES (1, $1, 1, $2)", [JSON.stringify({ receipts: [] }), now]);

  const id = "550e8400-e29b-41d4-a716-446655440099";
  await query(
    `INSERT INTO vendors (id, name, status, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING`,
    ["v-orphan", "Vendor Orphan", "Active", now],
  );
  await query(
    `INSERT INTO receipts (id, no, date, vendor_id, invoice_no, challan_no, challan_image, received_by, destination, notes, status, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (id) DO NOTHING`,
    ["rc-missing", "GRN-ORPHAN-1", "2026-01-15", "v-orphan", "INV-O1", "CH-O1", "", "Receiver", "Main Store", "", "Received", MGR.name, now],
  );
  await query(
    `INSERT INTO uploaded_files (id, original_name, stored_name, mime_type, size, uploaded_by, uploaded_at, receipt_id, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, "orphan.pdf", `${id}.png`, "image/png", 58, MGR.id, now, "rc-missing", now],
  );

  const { orphanedMetadata } = await detectOrphanUploads();
  assert.ok(orphanedMetadata.some((f) => f.id === id));
});

test("cleanupOrphanUploads removes orphan metadata and files", async () => {
  const now = new Date().toISOString();
  await query("DELETE FROM app_state WHERE id = 1");
  await query("INSERT INTO app_state (id, json, version, updated_at) VALUES (1, $1, 1, $2)", [JSON.stringify({ receipts: [] }), now]);

  const id = "550e8400-e29b-41d4-a716-446655440098";
  const storedName = `${id}.png`;
  // Production cleanup resolves paths through filePathFor(), whose upload root
  // is fixed at module import time. Use the same resolver here so this test is
  // valid both in the serial runner and when invoked standalone.
  const filePath = filePathFor(storedName);
  fs.writeFileSync(filePath, testBuffer);
  await query(
    `INSERT INTO vendors (id, name, status, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING`,
    ["v-orphan2", "Vendor Orphan 2", "Active", now],
  );
  await query(
    `INSERT INTO receipts (id, no, date, vendor_id, invoice_no, challan_no, challan_image, received_by, destination, notes, status, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (id) DO NOTHING`,
    ["rc-missing", "GRN-ORPHAN-2", "2026-01-15", "v-orphan2", "INV-O2", "CH-O2", "", "Receiver", "Main Store", "", "Received", MGR.name, now],
  );
  await query(
    `INSERT INTO uploaded_files (id, original_name, stored_name, mime_type, size, uploaded_by, uploaded_at, receipt_id, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [id, "to-clean.png", storedName, "image/png", testBuffer.length, MGR.id, now, "rc-missing", now],
  );

  const { metadataDeleted } = await cleanupOrphanUploads();
  assert.ok(metadataDeleted >= 1);
  assert.equal(await getFile(id), null);
  assert.ok(!fs.existsSync(filePath));
});

test("cleanupOrphanUploads does not delete files with valid receipts", async () => {
  const now = new Date().toISOString();
  const state = {
    receipts: [{
      id: "rc-valid",
      no: "GRN-2026-0001",
      date: "2026-01-15",
      vendorId: "v-1",
      invoiceNo: "INV-001",
      challanNo: "CH-001",
      challanImage: "",
      receivedBy: "Receiver",
      destination: "Main Store",
      notes: "",
      lines: [],
      status: "Received",
      createdBy: "Manager",
    }],
  };
  await query("DELETE FROM app_state WHERE id = 1");
  await query("INSERT INTO app_state (id, json, version, updated_at) VALUES (1, $1, 1, $2)", [JSON.stringify(state), now]);

  await query(
    `INSERT INTO vendors (id, name, status, created_at)
     VALUES ($1,$2,$3,$4)
     ON CONFLICT (id) DO NOTHING`,
    ["v-1", "Vendor One", "Active", now],
  );
  await query(
    `INSERT INTO receipts (id, no, date, vendor_id, invoice_no, challan_no, challan_image, received_by, destination, notes, status, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (id) DO NOTHING`,
    ["rc-valid", "GRN-2026-0001", "2026-01-15", "v-1", "INV-001", "CH-001", "", "Receiver", "Main Store", "", "Received", MGR.name, now],
  );
  const result = await storeFile(testBuffer, "valid.png", MGR.id, "rc-valid");
  assert.equal(result.ok, true, result.ok ? "" : result.error);
  if (!result.ok) return;

  const { metadataDeleted } = await cleanupOrphanUploads();
  assert.equal(metadataDeleted, 0);
  assert.ok(await getFile(result.file.id));
});

test("isLegacyDataUrl and isFileId helpers", () => {
  assert.equal(isLegacyDataUrl("data:image/png;base64,abc"), true);
  assert.equal(isLegacyDataUrl("550e8400-e29b-41d4-a716-446655440000"), false);
  assert.equal(isFileId("550e8400-e29b-41d4-a716-446655440000"), true);
  assert.equal(isFileId("data:image/png;base64,abc"), false);
});

/* ─────────────────────────────────────────────
   Attachment authorization (canViewReceiptAttachment)
   ───────────────────────────────────────────── */

// createReceipt() stores user.name, so fixtures must model real user ids and
// display names rather than pretending receipts store the creator's id.
const stateWithReceipt = JSON.stringify({
  users: [SA, SUB, MGR, RCP],
  receipts: [
    { id: "rc-1", no: "GRN-001", createdBy: MGR.name },
    { id: "rc-2", no: "GRN-002", createdBy: SA.name },
  ],
  perms: {
    Manager: ["stock.receive"],
    Receptionist: ["stock.receive"],
  },
});

test("canViewReceiptAttachment: Super Admin can view any receipt attachment", () => {
  assert.equal(canViewReceiptAttachment(SA, stateWithReceipt, "rc-1"), true);
  assert.equal(canViewReceiptAttachment(SA, stateWithReceipt, "rc-2"), true);
});

test("canViewReceiptAttachment: Sub Admin can view any receipt attachment", () => {
  assert.equal(canViewReceiptAttachment(SUB, stateWithReceipt, "rc-1"), true);
  assert.equal(canViewReceiptAttachment(SUB, stateWithReceipt, "rc-2"), true);
});

test("canViewReceiptAttachment: Manager who created the receipt can view it", () => {
  assert.equal(canViewReceiptAttachment(MGR, stateWithReceipt, "rc-1"), true); // MGR created rc-1
  assert.equal(canViewReceiptAttachment(MGR, stateWithReceipt, "rc-2"), false); // MGR did not create rc-2
});

test("canViewReceiptAttachment: Manager who did NOT create the receipt cannot view it", () => {
  assert.equal(canViewReceiptAttachment(MGR, stateWithReceipt, "rc-2"), false);
});

test("canViewReceiptAttachment: Receptionist who did NOT create the receipt cannot view it", () => {
  assert.equal(canViewReceiptAttachment(RCP, stateWithReceipt, "rc-1"), false);
  assert.equal(canViewReceiptAttachment(RCP, stateWithReceipt, "rc-2"), false);
});

test("canViewReceiptAttachment: unknown receipt ID returns false for non-Super Admin", () => {
  assert.equal(canViewReceiptAttachment(MGR, stateWithReceipt, "rc-999"), false);
  assert.equal(canViewReceiptAttachment(RCP, stateWithReceipt, "rc-999"), false);
  // Super Admin can view anything
  assert.equal(canViewReceiptAttachment(SA, stateWithReceipt, "rc-999"), true);
});

test("canViewReceiptAttachment: malformed state JSON returns false for non-Super Admin", () => {
  assert.equal(canViewReceiptAttachment(MGR, "{not valid json", "rc-1"), false);
  assert.equal(canViewReceiptAttachment(RCP, "{not valid json", "rc-1"), false);
  // Super Admin bypasses state parsing
  assert.equal(canViewReceiptAttachment(SA, "{not valid json", "rc-1"), true);
});

test("canViewReceiptAttachment: a real display-name creator is resolved through state.users", () => {
  assert.equal(canViewReceiptAttachment(MGR, stateWithReceipt, "rc-1"), true);
  assert.equal(canViewReceiptAttachment(RCP, stateWithReceipt, "rc-1"), false);
  assert.equal(canViewReceiptAttachment(SA, stateWithReceipt, "rc-1"), true);
  assert.equal(canViewReceiptAttachment(SUB, stateWithReceipt, "rc-1"), true);
});

test("canViewReceiptAttachment: a same-name user with a different id is denied", () => {
  const state = JSON.stringify({
    users: [{ id: "u-other", name: MGR.name, role: "Manager" }],
    receipts: [{ id: "rc-name", createdBy: MGR.name }],
  });
  assert.equal(canViewReceiptAttachment(MGR, state, "rc-name"), false);
  assert.equal(canViewReceiptAttachment({ id: "u-other", role: "Manager" }, state, "rc-name"), true);
});

test("canViewReceiptAttachment: duplicate display names fail closed", () => {
  const state = JSON.stringify({
    users: [
      { id: MGR.id, name: MGR.name, role: "Manager" },
      { id: "u-other", name: MGR.name, role: "Manager" },
    ],
    receipts: [{ id: "rc-name", createdBy: MGR.name }],
  });
  assert.equal(canViewReceiptAttachment(MGR, state, "rc-name"), false);
  assert.equal(canViewReceiptAttachment({ id: "u-other", role: "Manager" }, state, "rc-name"), false);
  // Supervisory roles still see everything regardless of registry ambiguity.
  assert.equal(canViewReceiptAttachment(SA, state, "rc-name"), true);
});

test("canViewReceiptAttachment: legacy id creators still resolve through state.users", () => {
  const state = JSON.stringify({
    users: [MGR, RCP],
    receipts: [{ id: "rc-legacy", createdBy: MGR.id }],
  });
  assert.equal(canViewReceiptAttachment(MGR, state, "rc-legacy"), true);
  assert.equal(canViewReceiptAttachment(RCP, state, "rc-legacy"), false);
});

test("canViewReceiptAttachment: malformed user registries fail closed", () => {
  const malformed = [
    JSON.stringify({ receipts: [{ id: "rc-1", createdBy: MGR.name }] }),
    JSON.stringify({ users: {}, receipts: [{ id: "rc-1", createdBy: MGR.name }] }),
    JSON.stringify({ users: [null], receipts: [{ id: "rc-1", createdBy: MGR.name }] }),
    JSON.stringify({ users: [{ id: MGR.id }], receipts: [{ id: "rc-1", createdBy: MGR.name }] }),
    JSON.stringify({ users: [MGR], receipts: [{ id: "rc-1", createdBy: 42 }] }),
  ];
  for (const state of malformed) {
    assert.equal(canViewReceiptAttachment(MGR, state, "rc-1"), false);
  }
  assert.equal(canViewReceiptAttachment(SA, malformed[0]!, "rc-1"), true);
});

/* ─────────────────────────────────────────────
   Upload route runtime harnesses (no live database or session)
   ───────────────────────────────────────────── */

type UploadSession = { id: string; name: string; role: string };

const g = globalThis as unknown as {
  __uploadCalls: string[];
  __uploadSessionUser: UploadSession | null;
  __uploadStateJson: string;
  __uploadGetFile: unknown;
  __uploadFileMeta: unknown;
  __uploadStoreResult: unknown;
  __uploadFile: unknown;
  __uploadReceiptId: string | undefined;
};
g.__uploadCalls = [];
g.__uploadSessionUser = null;
g.__uploadStateJson = "";
g.__uploadGetFile = null;
g.__uploadFileMeta = null;
g.__uploadStoreResult = undefined;
g.__uploadFile = null;
g.__uploadReceiptId = undefined;

const testsDir = fileURLToPath(new URL(".", import.meta.url));
const viewRouteDir = path.join(testsDir, ".upload-file-route-runtime");
const listRouteDir = path.join(testsDir, ".upload-list-route-runtime");
fs.mkdirSync(viewRouteDir, { recursive: true });
fs.mkdirSync(listRouteDir, { recursive: true });

const FAKE_NEXT_SERVER = `
export const NextResponse = class extends Response {
  static json(data, { status = 200, headers = {} } = {}) {
    return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });
  }
};
`;

const FAKE_AUTH = `
export async function sessionUser() {
  globalThis.__uploadCalls.push("sessionUser");
  return globalThis.__uploadSessionUser ?? null;
}
`;

const FAKE_DB_RUNTIME = `
export async function loadState() {
  globalThis.__uploadCalls.push("loadState");
  const json = globalThis.__uploadStateJson;
  return json ? { json, version: 1 } : null;
}
`;

fs.writeFileSync(path.join(viewRouteDir, "fake-next-server.ts"), FAKE_NEXT_SERVER);
fs.writeFileSync(path.join(viewRouteDir, "fake-auth.ts"), FAKE_AUTH);
fs.writeFileSync(path.join(viewRouteDir, "fake-db-runtime.ts"), FAKE_DB_RUNTIME);
fs.writeFileSync(path.join(viewRouteDir, "fake-request-guard.ts"), `
export function requestUploadOriginIsTrusted(req) {
  globalThis.__uploadCalls.push("origin");
  return true;
}
`);
fs.writeFileSync(path.join(viewRouteDir, "fake-file-storage.ts"), `
export { canViewReceiptAttachment, contentDispositionFilename } from "../../lib/file-storage.ts";
export async function getFile(id) {
  globalThis.__uploadCalls.push("getFile:" + id);
  return globalThis.__uploadGetFile ?? null;
}
export async function getFileMeta(id) {
  globalThis.__uploadCalls.push("getFileMeta:" + id);
  return globalThis.__uploadFileMeta ?? null;
}
export async function deleteFile() { return true; }
`);

fs.writeFileSync(path.join(listRouteDir, "fake-next-server.ts"), FAKE_NEXT_SERVER);
fs.writeFileSync(path.join(listRouteDir, "fake-auth.ts"), FAKE_AUTH);
fs.writeFileSync(path.join(listRouteDir, "fake-db-runtime.ts"), FAKE_DB_RUNTIME);
fs.writeFileSync(path.join(listRouteDir, "fake-request-guard.ts"), `
import { requestUploadOriginIsTrusted as realOrigin } from "../../lib/request-guard.ts";
export function requestUploadOriginIsTrusted(req) {
  globalThis.__uploadCalls.push("origin");
  return realOrigin(req);
}
export async function readMultipartFormDataLimited(req) {
  globalThis.__uploadCalls.push("readMultipartFormDataLimited");
  return {
    ok: true,
    formData: {
      get(name) {
        globalThis.__uploadCalls.push("formData.get:" + name);
        if (name === "file") return globalThis.__uploadFile;
        if (name === "receiptId") return globalThis.__uploadReceiptId;
        return null;
      }
    }
  };
}
`);
fs.writeFileSync(path.join(listRouteDir, "fake-file-storage.ts"), `
export { isSafeUploadFileName, validateDeclaredUpload, canViewReceiptAttachment, isReceiptCreator, receiptExistsInState, contentDispositionFilename, getFile, getFileMeta, deleteFile, listFiles } from "../../lib/file-storage.ts";
export async function cleanupOrphanUploads() {
  globalThis.__uploadCalls.push("cleanupOrphanUploads");
  return { deleted: [], failed: [] };
}
export async function storeFile(buffer, originalName, uploadedBy, receiptId) {
  globalThis.__uploadCalls.push("storeFile:" + String(receiptId));
  return globalThis.__uploadStoreResult ?? { ok: true, file: { id: "f-stored", originalName, storedName: "stored.png", mimeType: "image/png", size: buffer.length, uploadedBy, uploadedAt: "", receiptId } };
}
`);

const viewRouteSrc = fs.readFileSync(
  fileURLToPath(new URL("../app/api/uploads/[fileId]/route.ts", import.meta.url)),
  "utf8",
);
const viewRouteCopy = path.join(viewRouteDir, "route.ts");
const viewRouteRewritten = viewRouteSrc
  .replace('from "next/server"', 'from "./fake-next-server.ts"')
  .replace('from "../../../../lib/auth"', 'from "./fake-auth.ts"')
  .replace('from "../../../../lib/file-storage"', 'from "./fake-file-storage.ts"')
  .replace('from "../../../../lib/request-guard"', 'from "./fake-request-guard.ts"')
  .replace('from "../../../../lib/db-runtime"', 'from "./fake-db-runtime.ts"')
  .replaceAll('import("../../../../lib/file-storage.ts")', 'import("./fake-file-storage.ts")');
assert.ok(!viewRouteRewritten.includes("../../../../lib/"), "all lib imports in [fileId] route must be redirected");
fs.writeFileSync(viewRouteCopy, viewRouteRewritten);

const listRouteSrc = fs.readFileSync(
  fileURLToPath(new URL("../app/api/uploads/route.ts", import.meta.url)),
  "utf8",
);
const listRouteCopy = path.join(listRouteDir, "route.ts");
const listRouteRewritten = listRouteSrc
  .replace('from "next/server"', 'from "./fake-next-server.ts"')
  .replace('from "../../../lib/auth"', 'from "./fake-auth.ts"')
  .replace('from "../../../lib/file-storage"', 'from "./fake-file-storage.ts"')
  .replace('from "../../../lib/request-guard"', 'from "./fake-request-guard.ts"')
  .replace('from "../../../lib/db-runtime"', 'from "./fake-db-runtime.ts"');
assert.ok(!listRouteRewritten.includes("../../../lib/"), "all lib imports in uploads route must be redirected");
fs.writeFileSync(listRouteCopy, listRouteRewritten);

const viewRoute = (await import(pathToFileURL(viewRouteCopy).href)) as {
  GET(req: Request, ctx: { params: Promise<{ fileId: string }> }): Promise<Response>;
};
const listRoute = (await import(pathToFileURL(listRouteCopy).href)) as {
  POST(req: Request): Promise<Response>;
};

after(() => {
  fs.rmSync(viewRouteDir, { recursive: true, force: true });
  fs.rmSync(listRouteDir, { recursive: true, force: true });
});

const VIEW_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(24).fill(0)]);
const UPLOAD_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(32).fill(0)]);

function resetViewRoute(me: UploadSession, stateJson: string, fileUploaderId = me.id): void {
  g.__uploadCalls = [];
  g.__uploadSessionUser = me;
  g.__uploadStateJson = stateJson;
  g.__uploadFileMeta = null;
  const filePath = path.join(viewRouteDir, "receipt-attachment.png");
  fs.writeFileSync(filePath, VIEW_BYTES);
  g.__uploadGetFile = {
    file: {
      id: "f-view",
      originalName: "challan.png",
      storedName: "receipt-attachment.png",
      mimeType: "image/png",
      size: VIEW_BYTES.length,
      uploadedBy: fileUploaderId,
      uploadedAt: "2026-01-01T00:00:00.000Z",
      receiptId: "rc-shared",
    },
    filePath,
  };
}

function resetUploadRoute(me: UploadSession, receiptId: string | undefined): void {
  g.__uploadCalls = [];
  g.__uploadSessionUser = me;
  g.__uploadReceiptId = receiptId;
  g.__uploadStateJson = JSON.stringify({
    users: [SA, SUB, MGR, RCP],
    receipts: [{ id: "rc-owned", createdBy: MGR.name }],
  });
  g.__uploadStoreResult = undefined;
  g.__uploadFile = {
    name: "challan.png",
    type: "image/png",
    async arrayBuffer() {
      g.__uploadCalls.push("arrayBuffer");
      return new Uint8Array(UPLOAD_BYTES);
    },
  };
}

function uploadRequest(): Request {
  return new Request("https://app.test/api/uploads", {
    method: "POST",
    headers: { "content-type": "multipart/form-data; boundary=test", origin: "https://app.test" },
    body: "unused-by-fake-form-parser",
  });
}

test("GET /api/uploads/[fileId]: a non-creating uploader can view their own receipt-linked file", async () => {
  const state = JSON.stringify({
    users: [
      MGR,
      { id: "u-other", name: "Other Manager", role: "Manager" },
      { id: "u-third", name: "Third Person", role: "Manager" },
    ],
    receipts: [{ id: "rc-shared", createdBy: "Third Person" }],
  });
  const uploader: UploadSession = { id: MGR.id, name: MGR.name, role: "Manager" };
  resetViewRoute(uploader, state);

  assert.equal(
    canViewReceiptAttachment(uploader, state, "rc-shared"),
    false,
    "the receipt creator is a different user; only the uploader rule can grant access",
  );

  const res = await viewRoute.GET(new Request("https://app.test/api/uploads/f-view"), {
    params: Promise.resolve({ fileId: "f-view" }),
  });
  assert.equal(res.status, 200);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), VIEW_BYTES);

  const other: UploadSession = { id: "u-other", name: "Other Manager", role: "Manager" };
  // Same file, different viewer: neither user created the receipt and only the
  // first user uploaded the file, so the second viewer must be denied.
  resetViewRoute(other, state, uploader.id);
  const denied = await viewRoute.GET(new Request("https://app.test/api/uploads/f-view"), {
    params: Promise.resolve({ fileId: "f-view" }),
  });
  assert.equal(denied.status, 403);
});

test("POST /api/uploads rejects another user's receipt before any file bytes are read", async () => {
  const reader: UploadSession = { id: RCP.id, name: RCP.name, role: "Receptionist" };
  resetUploadRoute(reader, "rc-owned");

  const res = await listRoute.POST(uploadRequest());
  assert.equal(res.status, 403);
  assert.deepEqual(await res.json(), { error: "You do not have access to this receipt." });
  assert.ok(g.__uploadCalls.includes("loadState"), "authoritative state must be loaded");
  assert.ok(!g.__uploadCalls.includes("arrayBuffer"), "file bytes must not be read");
  assert.ok(!g.__uploadCalls.some((c) => c.startsWith("storeFile:")), "storage must not be touched");
});

test("POST /api/uploads rejects a nonexistent receipt before any file bytes are read", async () => {
  const creator: UploadSession = { id: MGR.id, name: MGR.name, role: "Manager" };
  resetUploadRoute(creator, "rc-missing");

  const res = await listRoute.POST(uploadRequest());
  assert.equal(res.status, 404);
  assert.deepEqual(await res.json(), { error: "Receipt not found." });
  assert.ok(g.__uploadCalls.includes("loadState"));
  assert.ok(!g.__uploadCalls.includes("arrayBuffer"), "file bytes must not be read");
  assert.ok(!g.__uploadCalls.some((c) => c.startsWith("storeFile:")), "storage must not be touched");
});

test("POST /api/uploads caps receiptId length before loading state or reading bytes", async () => {
  const creator: UploadSession = { id: MGR.id, name: MGR.name, role: "Manager" };
  resetUploadRoute(creator, "x".repeat(201));

  const res = await listRoute.POST(uploadRequest());
  assert.equal(res.status, 400);
  assert.ok(!g.__uploadCalls.includes("loadState"), "an overlong id must be rejected by the length cap");
  assert.ok(!g.__uploadCalls.includes("arrayBuffer"));
  assert.ok(!g.__uploadCalls.some((c) => c.startsWith("storeFile:")));
});

test("POST /api/uploads still stores a valid creator's receipt-linked upload", async () => {
  const creator: UploadSession = { id: MGR.id, name: MGR.name, role: "Manager" };
  resetUploadRoute(creator, "rc-owned");

  const res = await listRoute.POST(uploadRequest());
  assert.equal(res.status, 200);
  const body = (await res.json()) as { ok: boolean; file: { receiptId?: string; uploadedBy: string } };
  assert.equal(body.ok, true);
  assert.equal(body.file.receiptId, "rc-owned");
  assert.equal(body.file.uploadedBy, creator.id);
  assert.ok(g.__uploadCalls.includes("arrayBuffer"));
  assert.ok(g.__uploadCalls.includes("storeFile:rc-owned"));
  assert.ok(
    g.__uploadCalls.indexOf("loadState") < g.__uploadCalls.indexOf("arrayBuffer"),
    "authorization must precede reading file bytes",
  );
});

after(async () => {
  await harness?.cleanup();
});
