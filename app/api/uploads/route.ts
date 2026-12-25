import { NextResponse } from "next/server";
import { sessionUser } from "../../../lib/auth";
import {
  storeFile,
  deleteFile,
  listFiles,
  getFileMeta,
  cleanupOrphanUploads,
  isSafeUploadFileName,
  validateDeclaredUpload,
  receiptExistsInState,
  isReceiptCreator,
} from "../../../lib/file-storage";
import { requestUploadOriginIsTrusted, readMultipartFormDataLimited } from "../../../lib/request-guard";
import { loadState } from "../../../lib/db-runtime";

const reply = (data: unknown, status = 200) => NextResponse.json(data, { status });

const ALLOWED_ROLES = new Set(["Super Admin", "Sub Admin", "Manager", "Receptionist"]);
const MAX_RECEIPT_ID_LENGTH = 200;

/**
 * POST /api/uploads
 * Uploads a file (challan copy, product image, etc.) and stores it on disk.
 * Expects multipart/form-data with fields: file, receiptId (optional).
 * A receiptId must resolve against authoritative state and, for non-supervisors,
 * name a receipt the caller created.
 * Returns { ok: true, file: StoredFile }.
 *
 * POST /api/uploads?action=cleanup-orphans
 * Detects and removes orphan uploads: metadata rows whose referenced receipt
 * no longer exists, and physical files with no DB metadata.
 * Restricted to Super Admin.
 */
export async function POST(req: Request): Promise<Response> {
  const me = await sessionUser();
  if (!me || !ALLOWED_ROLES.has(me.role)) {
    return reply({ error: "Sign in required." }, 401);
  }
  // Authorization is checked first; unauthenticated callers never reach the
  // CSRF gate or any body/storage work.
  if (!requestUploadOriginIsTrusted(req)) {
    return reply({ error: "Cross-origin request rejected." }, 403);
  }

  const { searchParams } = new URL(req.url);
  const action = searchParams.get("action");

  // Cleanup orphans is Super Admin-only
  if (action === "cleanup-orphans") {
    if (me.role !== "Super Admin") {
      return reply({ error: "Only the Super Admin can clean up orphan uploads." }, 403);
    }
    const result = await cleanupOrphanUploads();
    return reply({ ok: true, ...result });
  }

  const parsedBody = await readMultipartFormDataLimited(req);
  if (!parsedBody.ok) {
    return reply({ error: parsedBody.error }, parsedBody.status);
  }

  try {
    const file = parsedBody.formData.get("file");
    if (!file || typeof file === "string" || typeof (file as Blob).arrayBuffer !== "function") {
      return reply({ error: "No file provided." }, 400);
    }
    const upload = file as File;
    const receiptValue = parsedBody.formData.get("receiptId");
    const receiptId = typeof receiptValue === "string" && receiptValue ? receiptValue : undefined;

    // A receipt id is a reference to an authoritative business record, not a
    // free-form tag. Validate it before reading file bytes or touching storage.
    if (receiptId !== undefined) {
      if (receiptId.length > MAX_RECEIPT_ID_LENGTH) {
        return reply({ error: "Invalid receipt reference." }, 400);
      }
      const state = await loadState();
      if (!state || !receiptExistsInState(state.json, receiptId)) {
        return reply({ error: "Receipt not found." }, 404);
      }
      if (
        me.role !== "Super Admin" &&
        me.role !== "Sub Admin" &&
        !isReceiptCreator(me, state.json, receiptId)
      ) {
        return reply({ error: "You do not have access to this receipt." }, 403);
      }
    }

    // Reject unexpected/traversal filenames before persisting any metadata.
    if (!isSafeUploadFileName(upload.name)) {
      return reply({ error: "Invalid file name." }, 400);
    }

    // The declared MIME type is only a claim: it must be allowlisted AND
    // match the bytes before storage is touched.
    const buffer = Buffer.from(await upload.arrayBuffer());
    const validation = validateDeclaredUpload(buffer, upload.type);
    if (!validation.ok) {
      return reply({ error: validation.error }, 400);
    }

    const result = await storeFile(buffer, upload.name, me.id, receiptId);
    if (!result.ok) {
      return reply({ error: result.error }, 400);
    }

    return reply({ ok: true, file: result.file });
  } catch {
    return reply({ error: "Upload failed." }, 500);
  }
}

/**
 * GET /api/uploads?fileId=...
 * Lists uploaded files, optionally filtered by receipt ID.
 */
export async function GET(req: Request): Promise<Response> {
  const me = await sessionUser();
  if (!me) {
    return reply({ error: "Sign in required." }, 401);
  }

  const { searchParams } = new URL(req.url);
  const receiptId = searchParams.get("receiptId") || undefined;
  const files = await listFiles(receiptId);

  // Filter by authorization: Super Admin sees all; others see only their own uploads.
  const filtered = me.role === "Super Admin"
    ? files
    : files.filter((f) => f.uploadedBy === me.id);

  return reply({ ok: true, files: filtered });
}

/**
 * DELETE /api/uploads?fileId=...
 * Deletes a file. Super Admin can delete any file; others can delete their own.
 */
export async function DELETE(req: Request): Promise<Response> {
  const me = await sessionUser();
  if (!me) {
    return reply({ error: "Sign in required." }, 401);
  }
  if (!requestUploadOriginIsTrusted(req)) {
    return reply({ error: "Cross-origin request rejected." }, 403);
  }

  const { searchParams } = new URL(req.url);
  const fileId = searchParams.get("fileId");
  if (!fileId) {
    return reply({ error: "Missing fileId." }, 400);
  }

  // Same rule as DELETE /api/uploads/[fileId]: Super Admin may delete any
  // file; every other role may delete only its own uploads. Without this
  // check any signed-in user could destroy another user's attachment.
  const meta = await getFileMeta(fileId);
  if (!meta) {
    return reply({ error: "File not found." }, 404);
  }
  if (me.role !== "Super Admin" && meta.uploadedBy !== me.id) {
    return reply({ error: "You can only delete your own uploads." }, 403);
  }

  const deleted = await deleteFile(fileId);
  if (!deleted) {
    return reply({ error: "File not found." }, 404);
  }

  return reply({ ok: true });
}
