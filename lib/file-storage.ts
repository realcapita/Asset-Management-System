import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { assertPostgresRuntimeConfig } from "./db-mode.ts";

async function pg() {
  assertPostgresRuntimeConfig();
  const mod = await import("./db-pg.ts");
  await mod.initializeSchema();
  return mod;
}

/* =========================================================
   FILE STORAGE ABSTRACTION
   Stores uploaded files (challan copies, product images, etc.)
   on disk outside the app_state JSON blob.
   ========================================================= */

// IMS_UPLOAD_DIR allows isolated tests to redirect file storage to a temp dir.
// Production/default: data/uploads under cwd. Must be set before module import.
export const UPLOAD_DIR = process.env.IMS_UPLOAD_DIR || path.join(process.cwd(), "data", "uploads");
const MAX_FILE_SIZE_MB = 5;

// Content signatures (magic bytes) for allowed formats.
// We validate by actual file content, never by client-supplied MIME type or extension.
const MAGIC_BYTES: Record<string, Buffer[]> = {
  "image/png": [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  "image/jpeg": [Buffer.from([0xff, 0xd8, 0xff])],
  // WebP is checked separately: RIFF bytes 4-7 hold the variable file size.
  "application/pdf": [Buffer.from([0x25, 0x50, 0x44, 0x46])],
};

/** The only formats the upload endpoint accepts, by actual content signature. */
export const ALLOWED_UPLOAD_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
]);

const MIME_EXTENSIONS: Record<string, string[]> = {
  "image/png": ["png"],
  "image/jpeg": ["jpg", "jpeg"],
  "image/webp": ["webp"],
  "application/pdf": ["pdf"],
};

const UUID_STORED_NAME_PATTERN = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const UUID_STORED_NAME = new RegExp(`^${UUID_STORED_NAME_PATTERN}$`);
const UUID_FILE_STORED_NAME = new RegExp(`^${UUID_STORED_NAME_PATTERN}\\.[a-zA-Z0-9]{1,16}$`);

export const BACKUP_ATTACHMENTS_OMITTED_WARNING =
  "Attachments (including any personal data contained in them) were omitted from this backup because attachment enumeration failed.";

/**
 * One-way display-name sanitizer. Path separators, control characters,
 * quotes and shell-special characters never survive, so this value is safe to
 * persist, return in JSON and interpolate into a Content-Disposition header.
 * Returns null when nothing usable remains.
 */
export function sanitizeOriginalName(name: string): string | null {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") return null;
  const sanitized = trimmed
    .replace(/[\/\\\x00-\x1F\x7F"'`;:<>|]/g, "_")
    .replace(/\.\./g, "_")
    .replace(/\s+/g, "_")
    .slice(0, 255);
  return sanitized || null;
}

/**
 * Reject unexpected client filenames at the upload boundary. Unlike
 * sanitizeOriginalName(), this is deliberately strict: a name that needed
 * repair is not accepted as-is.
 */
export function isSafeUploadFileName(name: unknown): name is string {
  if (typeof name !== "string" || name.length === 0 || name.length > 255) return false;
  if (name.trim() !== name) return false;
  if (name.includes("..") || /[\\/]/.test(name)) return false;
  if (/[\x00-\x1F\x7F"'`;:<>|]/.test(name)) return false;
  if (name.startsWith(".") || name.endsWith(".")) return false;
  return sanitizeOriginalName(name) !== null;
}

export function safeDisplayOriginalName(name: unknown): string {
  return typeof name === "string" ? (sanitizeOriginalName(name) ?? "attachment") : "attachment";
}

/**
 * Checks the client-declared media type against the allowlist AND the content
 * signature. The extension is never used as evidence of the real type.
 */
export function validateDeclaredUpload(
  buffer: Buffer,
  declaredMime: string | null | undefined,
): { ok: true; mimeType: string } | { ok: false; error: string } {
  const declared = typeof declaredMime === "string" ? declaredMime.split(";")[0]!.trim().toLowerCase() : "";
  if (!ALLOWED_UPLOAD_MIME_TYPES.has(declared)) {
    return { ok: false, error: "Invalid or unsupported file type." };
  }
  const detected = validateFile(buffer);
  if (!detected) {
    return { ok: false, error: "Invalid or unsupported file type." };
  }
  if (detected !== declared) {
    return { ok: false, error: "Declared file type does not match file content." };
  }
  return { ok: true, mimeType: detected };
}

export function extensionMatchesMime(name: string, mimeType: string): boolean {
  const ext = path.extname(name).toLowerCase().replace(/^\./, "");
  return Boolean(ext && (MIME_EXTENSIONS[mimeType] ?? []).includes(ext));
}

/** Header-injection-safe Content-Disposition value with an RFC 5987 fallback. */
export function contentDispositionFilename(originalName: string, disposition: "inline" | "attachment" = "inline"): string {
  const safe = safeDisplayOriginalName(originalName);
  const ascii = safe.replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(safe).replace(/['()*!]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export type StoredFile = {
  id: string;
  originalName: string;
  storedName: string;
  mimeType: string;
  size: number;
  uploadedBy: string;
  uploadedAt: string;
  receiptId?: string;
};

export type BackupAttachment = {
  id: string;
  originalName: string;
  storedName: string;
  mimeType: string;
  size: number;
  uploadedBy: string;
  uploadedAt: string;
  receiptId?: string | null;
  dataBase64: string;
};

export type StagedAttachment = {
  file: BackupAttachment;
  stagedPath: string;
  destinationPath: string;
  destinationExisted: boolean;
  previousContent?: Buffer;
};

/** Metadata rows written atomically with a restored application-state version. */
export type RestoreAttachmentMetadata = {
  id: string;
  originalName: string;
  storedName: string;
  mimeType: string;
  size: number;
  uploadedBy: string;
  uploadedAt: string;
  receiptId: string | null;
};

export type AttachmentStagingReport = {
  staged: StagedAttachment[];
  /** Byte-identical files already on disk; metadata still needs restoring. */
  skipped: BackupAttachment[];
  conflicts: string[];
  failed: string[];
};

export type AttachmentRestoreReport = {
  restored: number;
  skipped: number;
  conflicts: string[];
  missing: string[];
  failed: string[];
};

export type BackupAttachmentEnumeration = {
  files: BackupAttachment[];
  /** Machine-readable degradation notices; the API response must surface these. */
  warnings: string[];
};

/**
 * Enumerates attachment bytes for a backup without ever silently degrading to
 * a state-only export. Any enumeration/read failure returns an explicit
 * warning stating that attachments (and the personal data inside them) were
 * omitted.
 */
export async function enumerateBackupAttachments(deps: {
  listFiles: () => Promise<StoredFile[]>;
  getFile?: (fileId: string) => Promise<{ file: StoredFile; filePath: string } | null>;
}): Promise<BackupAttachmentEnumeration> {
  const getFile = deps.getFile;
  if (typeof getFile !== "function") {
    return { files: [], warnings: [BACKUP_ATTACHMENTS_OMITTED_WARNING] };
  }
  let metadata: StoredFile[];
  try {
    metadata = await deps.listFiles();
  } catch {
    return { files: [], warnings: [BACKUP_ATTACHMENTS_OMITTED_WARNING] };
  }

  const files: BackupAttachment[] = [];
  const warnings: string[] = [];
  for (const meta of metadata) {
    try {
      const result = await getFile(meta.id);
      if (!result) {
        warnings.push(`Attachment ${meta.id} was omitted from this backup because its bytes are missing.`);
        continue;
      }
      const bytes = await fs.promises.readFile(result.filePath);
      files.push({
        id: meta.id,
        originalName: safeDisplayOriginalName(meta.originalName),
        storedName: meta.storedName,
        mimeType: meta.mimeType,
        size: meta.size,
        uploadedBy: meta.uploadedBy,
        uploadedAt: meta.uploadedAt,
        receiptId: meta.receiptId ?? null,
        dataBase64: bytes.toString("base64"),
      });
    } catch {
      warnings.push(`Attachment ${meta.id} was omitted from this backup because its bytes could not be read.`);
    }
  }
  return { files, warnings };
}

function detectMimeType(buffer: Buffer): string | null {
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  for (const [mime, signatures] of Object.entries(MAGIC_BYTES)) {
    for (const sig of signatures) {
      if (buffer.length >= sig.length && buffer.subarray(0, sig.length).equals(sig)) {
        return mime;
      }
    }
  }
  return null;
}

export function ensureUploadDir(): void {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

function uploadRootPath(): string {
  // turbopackIgnore: true - UPLOAD_DIR is a runtime-configured upload directory
  return path.resolve(/*turbopackIgnore: true*/ UPLOAD_DIR);
}

/**
 * Resolves a generated stored name to exactly one file inside UPLOAD_DIR.
 * Refuses traversal, absolute names, non-UUID names and symlinks that escape
 * the upload directory. Never falls back to a broader directory.
 */
export function resolveUploadedFilePath(storedName: string): string {
  if (!isSafeStoredName(storedName)) {
    throw new Error("Refusing unsafe stored file path.");
  }
  const root = uploadRootPath();
  const target = path.resolve(root, storedName);
  const relative = path.relative(root, target);
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("Refusing unsafe stored file path.");
  }
  try {
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink()) {
      const realTarget = path.resolve(fs.realpathSync(target));
      const realRelative = path.relative(root, realTarget);
      if (!realRelative || realRelative === ".." || realRelative.startsWith(`..${path.sep}`) || path.isAbsolute(realRelative)) {
        throw new Error("Refusing unsafe stored file path.");
      }
    } else if (!stat.isFile()) {
      throw new Error("Refusing unsafe stored file path.");
    }
  } catch (error) {
    if (error && typeof error === "object" && (error as NodeJS.ErrnoException).code === "ENOENT") {
      return target;
    }
    throw error;
  }
  return target;
}

export function filePathFor(storedName: string): string {
  return resolveUploadedFilePath(storedName);
}

export type UploadWipeReport = {
  deleted: string[];
  failed: string[];
};

/**
 * Deletes all regular files inside the configured upload root. Used only after a
 * successful clear-all DB transaction. Never touches paths outside UPLOAD_DIR,
 * never follows symlink escapes, and never deletes directories.
 */
export async function wipeAllUploadFiles(): Promise<UploadWipeReport> {
  const root = uploadRootPath();
  await fs.promises.mkdir(root, { recursive: true });
  const report: UploadWipeReport = { deleted: [], failed: [] };
  const entries = await fs.promises.readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const candidate = path.resolve(root, entry.name);
    const relative = path.relative(root, candidate);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      report.failed.push(entry.name);
      continue;
    }
    let stat: fs.Stats;
    try {
      stat = await fs.promises.lstat(candidate);
    } catch {
      report.failed.push(entry.name);
      continue;
    }
    if (stat.isSymbolicLink()) {
      try {
        const real = path.resolve(await fs.promises.realpath(candidate));
        const realRel = path.relative(root, real);
        if (!realRel || realRel.startsWith("..") || path.isAbsolute(realRel)) {
          report.failed.push(entry.name);
          continue;
        }
      } catch {
        report.failed.push(entry.name);
        continue;
      }
    }
    if (!stat.isFile() && !stat.isSymbolicLink()) {
      // Preserve unexpected directories/staging roots; clear-all only owns files.
      continue;
    }
    try {
      await fs.promises.unlink(candidate);
      report.deleted.push(entry.name);
    } catch {
      report.failed.push(entry.name);
    }
  }
  return report;
}

/**
 * Validates a file buffer by content signature and size.
 * Returns the detected MIME type or null if invalid.
 */
export function validateFile(buffer: Buffer, maxSizeMB: number = MAX_FILE_SIZE_MB): string | null {
  if (buffer.length === 0) return null;
  if (buffer.length > maxSizeMB * 1024 * 1024) return null;
  return detectMimeType(buffer);
}

/**
 * Stores an uploaded file on disk and records metadata in PostgreSQL.
 * Returns { ok: true, file: StoredFile } or { ok: false, error }.
 */
export async function storeFile(
  buffer: Buffer,
  originalName: string,
  uploadedBy: string,
  receiptId?: string,
): Promise<{ ok: true; file: StoredFile } | { ok: false; error: string }> {
  const db = await pg();
  return db.storeFile(buffer, originalName, uploadedBy, receiptId);
}

/**
 * Retrieves file metadata and path for a given file ID.
 * Returns null if not found.
 */
export async function getFile(fileId: string): Promise<{ file: StoredFile; filePath: string } | null> {
  const db = await pg();
  return db.getFile(fileId);
}

/**
 * Deletes a file from disk and its metadata from PostgreSQL.
 * Returns true if deleted, false if not found.
 */
export async function deleteFile(fileId: string): Promise<boolean> {
  const db = await pg();
  return db.deleteFile(fileId);
}

/**
 * Lists all files, optionally filtered by receipt ID.
 */
export async function listFiles(receiptId?: string): Promise<StoredFile[]> {
  const db = await pg();
  return db.listFiles(receiptId);
}

/**
 * Checks whether a stored name is safe (no path traversal characters).
 * Only generated UUID-based names are allowed.
 */
export function isSafeStoredName(name: string): boolean {
  if (typeof name !== "string" || name.length === 0 || name.length > 300) return false;
  if (name.includes("..") || path.isAbsolute(name) || /[\\/]/.test(name) || /[\x00-\x1F\x7F]/.test(name)) return false;
  // Extensionless canonical UUIDs are valid: the app generates
  // `crypto.randomUUID() + ext` and ext is "" for extensionless originals.
  // Rejecting those aborted the whole restore for an unrelated attachment.
  if (UUID_STORED_NAME.test(name)) return true;
  return UUID_FILE_STORED_NAME.test(name);
}

/**
 * Determines if a challan image value is a legacy Base64 data URL.
 */
export function isLegacyDataUrl(value: string): boolean {
  return value.startsWith("data:");
}

/**
 * Determines if a challan image value is a stored file ID.
 */
export function isFileId(value: string): boolean {
  return /^[0-9a-fA-F-]{36}$/.test(value);
}

type ReceiptRecord = { id?: unknown; createdBy?: unknown };
type ResolvedUser = { id: string; name: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function findReceipt(stateJson: string, receiptId: string): ReceiptRecord | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stateJson);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.receipts)) return null;
  const receipt = parsed.receipts.find(
    (r): r is ReceiptRecord => isRecord(r) && r.id === receiptId,
  );
  return receipt ?? null;
}

function resolvedUsers(stateJson: string): ResolvedUser[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stateJson);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.users)) return null;
  const users: ResolvedUser[] = [];
  for (const entry of parsed.users) {
    if (
      !isRecord(entry) ||
      typeof entry.id !== "string" || !entry.id ||
      typeof entry.name !== "string" || !entry.name
    ) {
      return null;
    }
    users.push({ id: entry.id, name: entry.name });
  }
  return users;
}

/** True when a receipt with this id exists in the authoritative state. */
export function receiptExistsInState(stateJson: string, receiptId: string): boolean {
  return findReceipt(stateJson, receiptId) !== null;
}

/**
 * Resolves the stored receipt creator through state.users. createReceipt()
 * stores user.name, while legacy rows may hold a user id. Ambiguous values,
 * duplicate display names and malformed registries fail closed.
 */
export function isReceiptCreator(
  me: { id: string },
  stateJson: string,
  receiptId: string,
): boolean {
  const receipt = findReceipt(stateJson, receiptId);
  if (!receipt) return false;
  const users = resolvedUsers(stateJson);
  if (!users) return false;
  const createdBy = receipt.createdBy;
  if (typeof createdBy !== "string" || !createdBy) return false;
  const byId = users.filter((u) => u.id === createdBy);
  const byName = users.filter((u) => u.name === createdBy);
  // One unambiguous match only: duplicate names or an id/name collision must
  // never be interpreted as permission for either candidate.
  if (byId.length + byName.length !== 1) return false;
  return (byId[0] ?? byName[0])!.id === me.id;
}

/**
 * Checks whether a user has legitimate access to view a receipt-linked attachment.
 * Access is granted if:
 *   - The user is Super Admin or Sub Admin (supervisory roles see everything)
 *   - The user is the receipt's creator resolved through state.users
 *
 * Used by the /api/uploads/[fileId] route to enforce business-record-level
 * authorization beyond role-level permissions.
 */
export function canViewReceiptAttachment(
  me: { id: string; role: string },
  stateJson: string,
  receiptId: string,
): boolean {
  if (me.role === "Super Admin" || me.role === "Sub Admin") return true;
  return isReceiptCreator(me, stateJson, receiptId);
}

/**
 * Detects orphan uploads: files in the uploaded_files table whose referenced
 * receipt no longer exists, plus physical files on disk with no DB metadata.
 * Returns { orphanedMetadata, orphanedFiles }.
 */
export async function detectOrphanUploads(): Promise<{
  orphanedMetadata: StoredFile[];
  orphanedFiles: string[];
}> {
  const db = await pg();
  return db.detectOrphanUploads();
}

/**
 * Cleans up orphan uploads: deletes metadata rows for non-existent receipts
 * and removes physical files with no DB metadata. Returns the count of items cleaned.
 * Only deletes files whose receipt no longer exists (safe: never deletes
 * files referenced by valid records).
 */
export async function cleanupOrphanUploads(): Promise<{ metadataDeleted: number; filesDeleted: number }> {
  const db = await pg();
  return db.cleanupOrphanUploads();
}

function backupMetadataDescriptor(file: BackupAttachment): string {
  return JSON.stringify({
    originalName: safeDisplayOriginalName(file.originalName),
    storedName: file.storedName,
    mimeType: file.mimeType,
    size: file.size,
    uploadedBy: file.uploadedBy,
    uploadedAt: file.uploadedAt,
    receiptId: file.receiptId ?? null,
  });
}

/** Fails closed when backup rows disagree about an id or a stored file target. */
function assertUnambiguousBackupMetadata(files: BackupAttachment[]): void {
  const byId = new Map<string, string>();
  const byStoredName = new Map<string, string>();
  for (const file of files) {
    if (!UUID_STORED_NAME.test(file.id)) {
      throw new Error("Invalid attachment metadata: file id is not a UUID.");
    }
    // Throws on traversal, non-UUID and symlink-escape targets.
    resolveUploadedFilePath(file.storedName);
    const descriptor = backupMetadataDescriptor(file);
    const previousId = byStoredName.get(file.storedName);
    if (previousId !== undefined && previousId !== file.id) {
      throw new Error("Ambiguous attachment metadata: conflicting rows for a stored file target.");
    }
    const previousDescriptor = byId.get(file.id);
    if (previousDescriptor !== undefined && previousDescriptor !== descriptor) {
      throw new Error("Ambiguous attachment metadata: conflicting rows for the same file id.");
    }
    byId.set(file.id, descriptor);
    byStoredName.set(file.storedName, file.id);
  }
}

/** Validates backup rows and returns the metadata shape used by the atomic restore. */
export function backupAttachmentMetadata(files: BackupAttachment[]): RestoreAttachmentMetadata[] {
  assertUnambiguousBackupMetadata(files);
  return files.map((file) => ({
    id: file.id,
    originalName: safeDisplayOriginalName(file.originalName),
    storedName: file.storedName,
    mimeType: file.mimeType,
    size: file.size,
    uploadedBy: file.uploadedBy,
    uploadedAt: file.uploadedAt,
    receiptId: file.receiptId ?? null,
  }));
}

/** Promoted and byte-identical skipped files both need authoritative metadata. */
export function attachmentMetadataForRestore(
  promoted: StagedAttachment[],
  skipped: BackupAttachment[],
): RestoreAttachmentMetadata[] {
  return backupAttachmentMetadata([...promoted.map((item) => item.file), ...skipped]);
}

/**
 * Restores backup attachments: writes file data to disk and
 * restores metadata in PostgreSQL. Returns a report of restored, skipped,
 * conflicted, missing, and failed files.
 */
export async function restoreBackupAttachments(files: BackupAttachment[]): Promise<AttachmentRestoreReport> {
  assertUnambiguousBackupMetadata(files);
  ensureUploadDir();
  const report: AttachmentRestoreReport = { restored: 0, skipped: 0, conflicts: [], missing: [], failed: [] };
  for (const file of files) {
    if (!/^[0-9a-fA-F-]{36}$/.test(file.id) || !isSafeStoredName(file.storedName)) {
      report.failed.push(file.storedName || file.id || "unknown");
      continue;
    }
    let bytes: Buffer;
    try {
      bytes = Buffer.from(file.dataBase64, "base64");
    } catch {
      report.failed.push(file.storedName);
      continue;
    }
    if (bytes.length !== file.size || bytes.length > 5 * 1024 * 1024) {
      report.failed.push(file.storedName);
      continue;
    }
    const detectedMime = validateFile(bytes);
    if (!detectedMime || detectedMime !== file.mimeType) {
      report.failed.push(file.storedName);
      continue;
    }
    const destination = filePathFor(file.storedName);
    if (fs.existsSync(/*turbopackIgnore: true*/ destination)) {
      const existing = fs.readFileSync(/*turbopackIgnore: true*/ destination);
      if (existing.length === file.size && existing.equals(bytes)) report.skipped++;
      else report.conflicts.push(file.storedName);
      continue;
    }
    try {
      await fs.promises.writeFile(destination, bytes, { flag: "wx" });
      const written = fs.readFileSync(/*turbopackIgnore: true*/ destination);
      if (written.length !== file.size || !written.equals(bytes)) {
        try { await fs.promises.unlink(destination); } catch { /* ignore */ }
        report.failed.push(file.storedName);
        continue;
      }
      report.restored++;
    } catch {
      report.failed.push(file.storedName);
      continue;
    }

    try {
      const db = await pg();
      await db.restoreUploadedFileMetadata({ id: file.id, originalName: safeDisplayOriginalName(file.originalName), storedName: file.storedName, mimeType: file.mimeType, size: file.size, uploadedBy: file.uploadedBy, uploadedAt: file.uploadedAt, receiptId: file.receiptId ?? null });
    } catch {
      report.failed.push(file.storedName);
      try { await fs.promises.unlink(destination); } catch { /* ignore */ }
    }
  }
  return report;
}

export async function stageBackupAttachments(files: BackupAttachment[]): Promise<AttachmentStagingReport> {
  assertUnambiguousBackupMetadata(files);
  ensureUploadDir();
  const report: AttachmentStagingReport = { staged: [], skipped: [], conflicts: [], failed: [] };
  const stagingDir = path.join(uploadRootPath(), ".restore-staging", crypto.randomUUID());
  await fs.promises.mkdir(stagingDir, { recursive: true });

  for (const file of files) {
    if (!/^[0-9a-fA-F-]{36}$/.test(file.id) || !isSafeStoredName(file.storedName)) {
      report.failed.push(file.storedName || file.id || "unknown");
      continue;
    }
    let bytes: Buffer;
    try { bytes = Buffer.from(file.dataBase64, "base64"); } catch {
      report.failed.push(file.storedName); continue;
    }
    if (bytes.length !== file.size || bytes.length > 5 * 1024 * 1024) {
      report.failed.push(file.storedName); continue;
    }
    const detectedMime = validateFile(bytes);
    if (!detectedMime || detectedMime !== file.mimeType) {
      report.failed.push(file.storedName); continue;
    }
    const destination = filePathFor(file.storedName);
    if (fs.existsSync(/*turbopackIgnore: true*/ destination)) {
      const existing = fs.readFileSync(/*turbopackIgnore: true*/ destination);
      if (existing.length === file.size && existing.equals(bytes)) report.skipped.push(file);
      else report.conflicts.push(file.storedName);
      continue;
    }
    const stagedPath = path.join(stagingDir, file.storedName);
    try {
      await fs.promises.writeFile(stagedPath, bytes, { flag: "wx" });
      const written = fs.readFileSync(stagedPath);
      if (written.length !== file.size || !written.equals(bytes)) {
        try { await fs.promises.unlink(stagedPath); } catch { /* ignore */ }
        report.failed.push(file.storedName);
        continue;
      }
      report.staged.push({ file, stagedPath, destinationPath: destination, destinationExisted: false });
    } catch {
      report.failed.push(file.storedName);
    }
  }
  return report;
}

export async function discardStagedAttachments(report: AttachmentStagingReport): Promise<void> {
  const stagingRoots = new Set<string>();
  for (const item of report.staged) {
    stagingRoots.add(path.dirname(item.stagedPath));
  }
  for (const root of stagingRoots) {
    await fs.promises.rm(root, { recursive: true, force: true });
  }
}

export async function promoteStagedAttachments(report: AttachmentStagingReport): Promise<StagedAttachment[]> {
  const promoted: StagedAttachment[] = [];
  for (const item of report.staged) {
    try {
      await fs.promises.link(item.stagedPath, item.destinationPath);
      promoted.push(item);
    } catch (error) {
      if (!fs.existsSync(item.destinationPath)) throw error;
    }
  }
  return promoted;
}

export type AttachmentCompensationReport = {
  ok: boolean;
  failed: string[];
};

export async function compensatePromotedAttachments(
  promoted: StagedAttachment[],
  originalSnapshots: Map<string, Buffer | null>,
): Promise<AttachmentCompensationReport> {
  const failed: string[] = [];
  for (const item of [...promoted].reverse()) {
    const original = originalSnapshots.get(item.destinationPath);
    try {
      if (original === undefined || original === null) {
        await fs.promises.unlink(item.destinationPath);
      } else {
        await fs.promises.writeFile(item.destinationPath, original, { flag: "w" });
      }
    } catch {
      failed.push(item.destinationPath);
    }
  }
  return { ok: failed.length === 0, failed };
}

/**
 * Restores backup attachment metadata only in PostgreSQL. Used when the file data is already present
 * (e.g., after a staged restore) and only metadata needs to be reapplied.
 */
export async function restoreBackupAttachmentMetadata(files: BackupAttachment[]): Promise<void> {
  assertUnambiguousBackupMetadata(files);
  const db = await pg();
  for (const file of files) {
    await db.restoreUploadedFileMetadata({
      id: file.id,
      originalName: file.originalName,
      storedName: file.storedName,
      mimeType: file.mimeType,
      size: file.size,
      uploadedBy: file.uploadedBy,
      uploadedAt: file.uploadedAt,
      receiptId: file.receiptId ?? null,
    });
  }
}


/**
 * Returns attachment metadata even when the physical file is missing.
 * Used for reconciliation and safe user-facing missing-attachment handling.
 */
export async function getFileMeta(fileId: string): Promise<StoredFile | null> {
  const db = await pg();
  return db.getFileMeta(fileId);
}
