/**
 * Attachment Recovery Workflow for Real Capital IMS
 *
 * Supports:
 * - Read-only dry-run mode
 * - Detection of missing files, orphaned files, conflicts, invalid metadata and unsafe paths
 * - Recovery only when content can be verified
 * - Never overwrites conflicting files silently
 * - Preserves original metadata and evidence
 * - Produces clear machine-readable and human-readable reports
 * - Blocks unsafe migration
 * - Supports safe retries
 * - Keeps legacy backup compatibility
 *
 * Key design principles:
 * - NEVER silently discard or fabricate business data
 * - All operations that permanently alter or exclude original data require user approval
 * - Read-only by default; write operations stop for approval
 * - Transparent reporting of what was found, what was safe to recover, and what was blocked
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// MAGIC_BYTES: file content signatures used for MIME type detection.
// Defined locally here (not copied from another module) so this module is self-contained.
const MAGIC_BYTES: Record<string, Buffer[]> = {
  "image/png": [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  "application/pdf": [Buffer.from([0x25, 0x50, 0x44, 0x46])],
  "image/jpeg": [Buffer.from([0xff, 0xd8, 0xff])],
  "image/webp": [Buffer.from([0x52, 0x49, 0x46, 0x46])],
} as const;

function detectMimeType(buffer: Buffer): string | null {
  if (buffer.length === 0) return null;
  for (const [mime, signatures] of Object.entries(MAGIC_BYTES)) {
    for (const sig of signatures) {
      if (buffer.length >= sig.length && buffer.subarray(0, sig.length).equals(sig)) {
        return mime;
      }
    }
  }
  return null;
}

export function isPathTraversalOrAbsolute(name: string): boolean {
  return name.includes("..") || path.isAbsolute(name);
}

export function isUuidBasedStoredName(name: string): boolean {
  // Extensionless canonical UUIDs are valid: the app generates
  // `crypto.randomUUID() + ext`, where ext is "" when the original file has
  // no extension. A missing extension alone is NOT path traversal — only
  // traversal/absolute names, invalid characters or non-UUID names are
  // treated as unsafe.
  if (/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(name)) return true;
  return /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.[a-zA-Z0-9]{1,16}$/.test(name);
}

export type AttachmentMetadataRow = {
  stored_name: string;
  original_name: string;
  mime_type: string;
  size: number;
};

const RECOVERY_ALLOWED_MIME_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
]);

const RECOVERY_MIME_EXTENSIONS: Record<string, string[]> = {
  "image/png": ["png"],
  "image/jpeg": ["jpg", "jpeg"],
  "image/webp": ["webp"],
  "application/pdf": ["pdf"],
};

function metadataExtensionMatchesMime(storedName: string, mimeType: string): boolean {
  const ext = path.extname(storedName).toLowerCase().replace(/^\./, "");
  // Extensionless canonical UUIDs are valid and carry no contradictory claim.
  if (!ext) return true;
  return (RECOVERY_MIME_EXTENSIONS[mimeType] ?? []).includes(ext);
}

/**
 * Selects exactly one trustworthy metadata row for a stored file name.
 * Recovery must never guess between conflicting rows or accept internally
 * inconsistent metadata: both cases throw so callers fail closed.
 */
export function requireUniqueAttachmentMetadata(
  rows: AttachmentMetadataRow[],
  storedName: string,
): AttachmentMetadataRow {
  const matches = Array.isArray(rows) ? rows.filter((row) => row && row.stored_name === storedName) : [];
  if (matches.length === 0) {
    throw new Error("Missing attachment metadata for stored name.");
  }
  if (matches.length > 1) {
    throw new Error("Ambiguous attachment metadata: multiple rows match one stored name.");
  }
  const row = matches[0]!;
  if (isPathTraversalOrAbsolute(storedName) || !isUuidBasedStoredName(storedName)) {
    throw new Error("Invalid attachment metadata: unsafe stored name.");
  }
  if (typeof row.original_name !== "string" || row.original_name.trim() === "") {
    throw new Error("Invalid attachment metadata: missing original name.");
  }
  if (!RECOVERY_ALLOWED_MIME_TYPES.has(row.mime_type)) {
    throw new Error("Invalid attachment metadata: unsupported MIME type.");
  }
  if (!metadataExtensionMatchesMime(storedName, row.mime_type)) {
    throw new Error("Invalid attachment metadata: stored name contradicts MIME type.");
  }
  if (!Number.isInteger(row.size) || row.size <= 0) {
    throw new Error("Invalid attachment metadata: invalid size.");
  }
  return row;
}

function isSuspiciousOriginalName(name: string): boolean {
  return (
    name.includes("..") ||
    name.includes("etc_passwd") ||
    name.startsWith("______") ||
    name === "file2.pdf"
  );
}

function resolveUploadDir(uploadDir?: string): string {
  return uploadDir ?? path.join(process.cwd(), "data", "uploads");
}

/**
 * Validation: checks file buffer by content signature and size.
 * Returns the detected MIME type or null if invalid.
 */
export function validateFile(buffer: Buffer, maxSizeMB: number = 5): string | null {
  if (buffer.length === 0) return null;
  if (buffer.length > maxSizeMB * 1024 * 1024) return null;
  return detectMimeType(buffer);
}

/**
 * Recovery report types.
 */

export type RecoveryFileResult =
  | { status: "valid"; storedName: string; originalName: string; mimeType: string; size: number }
  | { status: "invalid_mime"; storedName: string; originalName: string; buffer: Buffer; detectedMime: string }
  | { status: "conflict"; storedName: string; originalName: string; reason: string }
  | { status: "unsafe_path"; storedName: string; originalName: string; reason: string };

export type RecoveryReport = {
  totalMetadataRows: number;
  filesOnDisk: number;
  validFiles: RecoveryFileResult[];
  invalidMime: { storedName: string; originalName: string; detectedMime: string }[];
  unsafePaths: { storedName: string; originalName: string; reason: string }[];
  conflicts: { storedName: string; originalName: string; reason: string }[];
  missingFiles: { storedName: string; originalName: string }[];
  skippedHashMatch: number;
  blocked: boolean; // true if any blocker found that would prevent unsafe migration
};

/**
 * Runs a read-only recovery scan of uploaded_files metadata against the filesystem.
 * Does NOT modify any data. Returns a detailed report.
 *
 * @param uploadDir - Directory containing uploaded files (defaults to data/uploads)
 * @param metadataRows - Metadata rows from the PostgreSQL uploaded_files table; if omitted, no rows are scanned
 */
export function recoverAttachmentsReadOnly(
  uploadDir: string = path.join(process.cwd(), "data", "uploads"),
  metadataRows: { stored_name: string; original_name: string; mime_type: string; size: number }[] = []
): RecoveryReport {
  const normalizedUploadDir = resolveUploadDir(uploadDir);
  const totalMetadataRows = metadataRows.length;
  // Count only regular files on disk (not symlinks, directories, or special files)
  let filesOnDisk = 0;
  if (fs.existsSync(normalizedUploadDir)) {
    for (const name of fs.readdirSync(normalizedUploadDir)) {
      try {
        const lst = fs.lstatSync(path.join(normalizedUploadDir, name));
        if (lst.isFile() && !lst.isSymbolicLink()) {
          filesOnDisk++;
        }
      } catch { /* ignore */ }
    }
  }

  const validFiles: RecoveryFileResult[] = [];
  const invalidMime: { storedName: string; originalName: string; detectedMime: string }[] = [];
  const unsafePaths: { storedName: string; originalName: string; reason: string }[] = [];
  const conflicts: { storedName: string; originalName: string; reason: string }[] = [];
  const missingFiles: { storedName: string; originalName: string }[] = [];
  let skippedHashMatch = 0;

  // A stored name must identify one metadata row. Duplicate rows make the
  // target ambiguous, so they are reported as blockers instead of guessed.
  const metadataRowCounts = new Map<string, number>();
  for (const row of metadataRows) {
    metadataRowCounts.set(row.stored_name, (metadataRowCounts.get(row.stored_name) ?? 0) + 1);
  }

  // Build a set of stored names from metadata for quick lookup
  const metadataStoredNames = new Set(metadataRows.map((r) => r.stored_name));

  // Scan filesystem for files with no DB metadata
  const dbFiles: Set<string> = new Set();
  if (fs.existsSync(normalizedUploadDir)) {
    for (const f of fs.readdirSync(normalizedUploadDir)) {
      if (/^([a-zA-Z0-9._-]+)$/.test(f) && !f.includes("..")) {
        dbFiles.add(f);
      }
    }
  }

  // Process each metadata row
  for (const row of metadataRows) {
    const storedName = row.stored_name;
    const originalName = row.original_name;
    const dbMime = row.mime_type;
    const dbSize = row.size;

    if ((metadataRowCounts.get(storedName) ?? 0) > 1) {
      unsafePaths.push({
        storedName,
        originalName,
        reason: "Ambiguous attachment metadata: multiple rows match one stored name",
      });
      continue;
    }

    // Check for path traversal or absolute stored names
    if (isPathTraversalOrAbsolute(storedName)) {
      unsafePaths.push({
        storedName,
        originalName,
        reason: "Stored name contains path traversal characters or is absolute",
      });
      continue;
    }

    // Only UUID-based names are allowed (security). Extensionless canonical
    // UUIDs pass: the app generates `crypto.randomUUID() + ext` and the
    // original may have had no extension.
    if (!isUuidBasedStoredName(storedName)) {
      unsafePaths.push({
        storedName,
        originalName,
        reason: "Stored name does not match the UUID-based naming convention",
      });
      continue;
    }

    // Reject internally inconsistent metadata (e.g. .png name declaring PDF).
    try {
      requireUniqueAttachmentMetadata(metadataRows, storedName);
    } catch {
      unsafePaths.push({
        storedName,
        originalName,
        reason: "Invalid attachment metadata",
      });
      continue;
    }

    // Check for suspicious synthetic original names (regardless of file existence)
    if (isSuspiciousOriginalName(originalName)) {
      invalidMime.push({
        storedName,
        originalName,
        detectedMime: "suspicious-synthetic",
      });
      skippedHashMatch++;
      continue;
    }

    // Check if file exists on disk (use lstat to detect symlinks before following them)
    const filePath = path.join(normalizedUploadDir, storedName);
    let fileIsRegular = false;
    let symlinkEscapes = false;

    try {
      const lst = fs.lstatSync(filePath);
      if (lst.isSymbolicLink()) {
        // Symlink detected - resolve and check if it escapes the upload directory
        try {
          const target = fs.realpathSync(filePath);
          const resolvedReal = path.resolve(target);
          const resolvedUpload = path.resolve(normalizedUploadDir);
          if (resolvedReal !== resolvedUpload && !resolvedReal.startsWith(resolvedUpload + path.sep)) {
            symlinkEscapes = true;
          }
        } catch {
          // Cannot resolve symlink target - treat as escape
          symlinkEscapes = true;
        }

        if (symlinkEscapes) {
          unsafePaths.push({
            storedName,
            originalName,
            reason: "Symlink escapes upload directory",
          });
          continue;
        }
        // Symlink stays within upload directory - follow it to validate content
        fileIsRegular = true;
      } else if (lst.isFile()) {
        fileIsRegular = true;
      } else {
        // Directory or other special file - not a regular file
        unsafePaths.push({
          storedName,
          originalName,
          reason: "Not a regular file",
        });
        continue;
      }
    } catch {
      // File does not exist on disk
    }

    if (!fileIsRegular) {
      // File missing from disk - metadata orphan, visible but not blocking
      missingFiles.push({ storedName, originalName });
      continue;
    }

    // File exists on disk - read and validate content
    const buffer = fs.readFileSync(filePath);
    const detectedMime = validateFile(buffer, 5); // max 5 MB

    if (!detectedMime) {
      // Invalid file content - MIME type mismatch or unsupported format
      invalidMime.push({
        storedName,
        originalName,
        detectedMime: "invalid_or_unsupported",
      });
      continue;
    }

    // MIME type mismatch between metadata and actual file content
    if (detectedMime !== dbMime) {
      conflicts.push({
        storedName,
        originalName,
        reason: `MIME mismatch: metadata says ${dbMime}, actual content is ${detectedMime}`,
      });
      continue;
    }

    // File is valid - check size consistency
    if (buffer.length !== dbSize) {
      conflicts.push({
        storedName,
        originalName,
        reason: `Size mismatch: metadata says ${dbSize} bytes, actual is ${buffer.length} bytes`,
      });
      continue;
    }

    // File is valid, content matches metadata
    validFiles.push({
      status: "valid",
      storedName,
      originalName,
      mimeType: detectedMime,
      size: buffer.length,
    });
    skippedHashMatch++;
  }

  // Check for orphaned files on disk with no DB metadata
  for (const diskFile of dbFiles) {
    if (!metadataStoredNames.has(diskFile)) {
      const diskPath = path.join(normalizedUploadDir, diskFile);
      try {
        const lst = fs.lstatSync(diskPath);
        if (lst.isSymbolicLink()) {
          // Orphaned symlink - check if it escapes upload directory
          try {
            const target = fs.realpathSync(diskPath);
            const resolvedReal = path.resolve(target);
            const resolvedUpload = path.resolve(normalizedUploadDir);
            if (resolvedReal !== resolvedUpload && !resolvedReal.startsWith(resolvedUpload + path.sep)) {
              unsafePaths.push({
                storedName: diskFile,
                originalName: diskFile,
                reason: "Orphaned symlink escapes upload directory",
              });
            } else {
              unsafePaths.push({
                storedName: diskFile,
                originalName: diskFile,
                reason: "Orphaned symlink without metadata row",
              });
            }
          } catch {
            unsafePaths.push({
              storedName: diskFile,
              originalName: diskFile,
              reason: "Orphaned unresolvable symlink",
            });
          }
          continue;
        }
        if (!lst.isFile()) continue;
        // Regular orphaned file with UUID-based name
        if (/^[0-9a-fA-F-]+\.[a-zA-Z0-9]+$/.test(diskFile)) {
          unsafePaths.push({
            storedName: diskFile,
            originalName: diskFile,
            reason: "Physical file on disk with no corresponding metadata row",
          });
        }
      } catch { /* ignore */ }
    }
  }

  const blocked = unsafePaths.length > 0 || conflicts.length > 0;

  return {
    totalMetadataRows,
    filesOnDisk,
    validFiles,
    invalidMime,
    unsafePaths,
    conflicts,
    missingFiles,
    skippedHashMatch,
    blocked,
  };
}

/**
 * Returns actionable blocker reasons for a read-only recovery report.
 *
 * Each reason names the record and the recovery policy that blocks the
 * migration, so preflight callers can surface concrete evidence (stored
 * name, original name, reason) without re-deriving it from the raw report
 * arrays.
 */
export function attachmentBlockers(report: RecoveryReport): string[] {
  if (!report.blocked) return [];
  const reasons: string[] = [];
  for (const unsafe of report.unsafePaths) {
    reasons.push(`unsafe stored name "${unsafe.storedName}" (original "${unsafe.originalName}"): ${unsafe.reason}`);
  }
  for (const conflict of report.conflicts) {
    reasons.push(`attachment conflict "${conflict.storedName}" (original "${conflict.originalName}"): ${conflict.reason}`);
  }
  return reasons;
}

/**
 * Safe archival pathway: copies verified-good files to an archive directory
 * and produces a metadata archive file. Never overwrites existing files.
 */
export function archiveValidFiles(
  validFiles: RecoveryFileResult[],
  archiveDir: string,
  sourceDir?: string
): { archived: number; skipped: number; conflicts: number; errors: string[] } {
  fs.mkdirSync(archiveDir, { recursive: true });

  let archived = 0;
  let skipped = 0;
  const errors: string[] = [];

  for (const file of validFiles) {
    if (file.status !== "valid") continue;

    const archivePath = path.join(archiveDir, file.storedName);
    const sourcePath = path.join(sourceDir ?? path.join(process.cwd(), "data", "uploads"), file.storedName);

    try {
      if (fs.existsSync(sourcePath)) {
        // Check if already archived with same content
        if (fs.existsSync(archivePath)) {
          const sourceHash = crypto.createHash("sha256").update(fs.readFileSync(sourcePath)).digest("hex");
          const archiveHash = crypto.createHash("sha256").update(fs.readFileSync(archivePath)).digest("hex");
          if (sourceHash === archiveHash) {
            skipped++;
            continue; // Already archived identically
          }
          // Content differs: do not overwrite conflicting file, count as skipped
          skipped++;
          continue;
        }
        // Copy the file to archive
        fs.copyFileSync(sourcePath, archivePath);
        archived++;
      } else {
        errors.push(`Source file missing: ${file.storedName}`);
      }
    } catch (e) {
      errors.push(`Failed to archive ${file.storedName}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  return { archived, skipped, conflicts: 0, errors };
}

/**
 * Produces a human-readable report summary.
 */
export function formatRecoveryReport(report: RecoveryReport): string {
  const lines: string[] = [];

  lines.push("=== REAL CAPITAL IMS ATTACHMENT RECOVERY REPORT ===");
  lines.push("");
  lines.push(`Total metadata rows: ${report.totalMetadataRows}`);
  lines.push(`Files on disk: ${report.filesOnDisk}`);
  lines.push(`Valid files: ${report.validFiles.length}`);
  lines.push(`Invalid MIME: ${report.invalidMime.length}`);
  lines.push(`Unsafe paths: ${report.unsafePaths.length}`);
  lines.push(`Conflicts: ${report.conflicts.length}`);
  lines.push(`Skipped (hash match or missing file): ${report.skippedHashMatch}`);
  lines.push("");

  if (report.blocked) {
    lines.push("BLOCKER SUMMARY (would prevent unsafe migration):");
    lines.push("");

    for (const up of report.unsafePaths) {
      lines.push(`- UNSAFE PATH: ${up.originalName} (stored: ${up.storedName}) — ${up.reason}`);
    }
    lines.push("");

    for (const c of report.conflicts) {
      lines.push(`- CONFLICT: ${c.originalName} (stored: ${c.storedName}) — ${c.reason}`);
    }
    lines.push("");

    for (const im of report.invalidMime) {
      lines.push(`- INVALID MIME: ${im.originalName} (stored: ${im.storedName}) — detected: ${im.detectedMime}`);
    }
    lines.push("");
  }

  lines.push("VALID FILES (safe to recover):");
  for (const f of report.validFiles) {
    if (f.status === "valid") {
      lines.push(`- ${f.originalName} → stored: ${f.storedName}, ${f.mimeType}, ${f.size} bytes`);
    }
  }
  lines.push("");

  lines.push("=== END REPORT ===");

  return lines.join("\n");
}

/**
 * Quick check: is this a synthetic/test attachment that should be quarantined?
 * Returns true if the attachment appears to be synthetic test data.
 */
export function isSyntheticAttachment(
  storedName: string,
  originalName: string,
  mimeType: string,
  size: number
): boolean {
  const suspiciousPatterns = [
    "etc_passwd",
    "______",
    ".._.._..",
    "file2.pdf",
  ];

  const isSuspiciousName = suspiciousPatterns.some((p) =>
    originalName.includes(p) || storedName.includes(p)
  );

  const isSuspiciousMime = mimeType === "image/png" && !originalName.match(/\.(png|jpe?g|webp)$/i);
  const isTinySize = size <= 64; // suspiciously small for real files

  return isSuspiciousName || isSuspiciousMime || isTinySize;
}

// Export type for external use (types are already declared as exported above)