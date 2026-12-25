import { NextResponse } from "next/server";
import fs from "node:fs";
import { sessionUser } from "../../../../lib/auth";
import { getFile, deleteFile, canViewReceiptAttachment, contentDispositionFilename } from "../../../../lib/file-storage";
import { requestUploadOriginIsTrusted } from "../../../../lib/request-guard";
import { loadState } from "../../../../lib/db-runtime";

const reply = (data: unknown, status = 200) => NextResponse.json(data, { status });

/**
 * GET /api/uploads/[fileId]
 * Retrieves an uploaded file.
 * Authorization:
 *   - Super Admin / Sub Admin: any file.
 *   - File linked to a receipt: user must have legitimate business-record
 *     access (created the receipt or uploaded the file).
 *   - File not linked to a receipt: only the uploader or Super Admin.
 */
/**
 * Shared authorization for viewing a stored attachment.
 *   - Super Admin / Sub Admin: any file.
 *   - Receipt-linked files: need legitimate receipt access.
 *   - Non-receipt files: uploader-only (or Super Admin/Sub Admin).
 */
async function mayViewFile(me: Awaited<ReturnType<typeof sessionUser>>, file: { receiptId?: string; uploadedBy?: string }): Promise<boolean> {
  if (!me) return false;
  if (me.role === "Super Admin" || me.role === "Sub Admin") return true;
  if (file.receiptId) {
    // The uploader keeps access to their own attachment even when somebody
    // else created the linked receipt.
    if (file.uploadedBy === me.id) return true;
    const s = await loadState();
    return Boolean(s && canViewReceiptAttachment(me, s.json, file.receiptId));
  }
  return file.uploadedBy === me.id;
}

/**
 * HEAD /api/uploads/[fileId] — availability probe for authorization-aware
 * clients. Applies the same authorization as GET so it cannot be used to
 * enumerate other users' attachments. Returns 404 for both unknown and
 * unauthorized files, and 410 only when authorized metadata survives but the
 * bytes are missing. No body, no path leakage.
 */
export async function HEAD(
  req: Request,
  { params }: { params: Promise<{ fileId: string }> },
): Promise<Response> {
  const me = await sessionUser();
  if (!me) return new NextResponse(null, { status: 401 });
  const { fileId } = await params;
  const result = await getFile(fileId);
  const { getFileMeta } = await import("../../../../lib/file-storage.ts");
  const meta = result ? null : await getFileMeta(fileId);
  const record = result?.file ?? meta;
  if (!record || !(await mayViewFile(me, record))) {
    return new NextResponse(null, { status: 404 });
  }
  if (result) return new NextResponse(null, { status: 200 });
  return new NextResponse(null, { status: 410 });
}

export async function GET(
  req: Request,
  { params }: { params: Promise<{ fileId: string }> },
): Promise<Response> {
  const me = await sessionUser();
  if (!me) {
    return reply({ error: "Sign in required." }, 401);
  }

  const { fileId } = await params;
  const result = await getFile(fileId);
  if (!result) {
    const { getFileMeta } = await import("../../../../lib/file-storage.ts");
    const meta = await getFileMeta(fileId);
    if (meta && (await mayViewFile(me, meta))) {
      return reply({ error: "Attachment file is missing from storage. Metadata is preserved; recovery is required.", code: "ATTACHMENT_MISSING", fileId }, 410);
    }
    return reply({ error: "File not found." }, 404);
  }

  if (!(await mayViewFile(me, result.file))) {
    return reply({ error: "You do not have access to this file." }, 403);
  }

  try {
    const buffer = fs.readFileSync(result.filePath);
    return new NextResponse(buffer, {
      status: 200,
      headers: {
        "content-type": result.file.mimeType,
        "content-disposition": contentDispositionFilename(result.file.originalName, "inline"),
        "content-length": String(result.file.size),
        "cache-control": "private, max-age=3600",
      },
    });
  } catch {
    return reply({ error: "File not found." }, 404);
  }
}

/**
 * DELETE /api/uploads/[fileId]
 * Deletes a file. Stricter authorization than viewing:
 *   - Super Admin: any file.
 *   - Others: only their own uploads.
 */
export async function DELETE(
  req: Request,
  { params }: { params: Promise<{ fileId: string }> },
): Promise<Response> {
  const me = await sessionUser();
  if (!me) {
    return reply({ error: "Sign in required." }, 401);
  }
  if (!requestUploadOriginIsTrusted(req)) {
    return reply({ error: "Cross-origin request rejected." }, 403);
  }

  const { fileId } = await params;

  const result = await getFile(fileId);
  if (!result) {
    return reply({ error: "File not found." }, 404);
  }

  // Stricter than viewing: only Super Admin or the uploader may delete.
  if (me.role !== "Super Admin" && result.file.uploadedBy !== me.id) {
    return reply({ error: "You can only delete your own uploads." }, 403);
  }

  const deleted = await deleteFile(fileId);
  if (!deleted) {
    return reply({ error: "File not found." }, 404);
  }

  return reply({ ok: true });
}
