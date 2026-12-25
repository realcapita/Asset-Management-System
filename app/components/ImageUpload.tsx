"use client";

import { ChangeEvent, DragEvent, ClipboardEvent, KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import { FileText, ImagePlus, Loader2, Trash2, Upload, Eye } from "lucide-react";

type ImageUploadProps = {
  value?: string;
  onChange: (value: string) => void;
  label?: string;
  helperText?: string;
  disabled?: boolean;
  maxSizeMB?: number;
  allowPdf?: boolean;
  compact?: boolean;
};

/** Returns true if the value is a legacy Base64 data URL. */
function isLegacyDataUrl(value: string): boolean {
  return value.startsWith("data:");
}

/** Returns true if the value looks like a stored file ID (UUID). */
function isFileId(value: string): boolean {
  return /^[0-9a-fA-F-]{36}$/.test(value);
}

/** Only genuine image data URLs may be rendered as an image. */
function isImageDataUrl(value: string): boolean {
  return value.startsWith("data:image/");
}

/** Shows a small, human-readable size next to an uploaded filename. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Builds a view URL for a stored file ID. */
function fileViewUrl(fileId: string): string {
  return `/api/uploads/${fileId}`;
}

/**
 * Opens an attachment: for legacy data URLs, decode inline; for file IDs,
 * probe availability over HEAD first so a missing physical file never opens
 * a broken window — the user sees a short alert instead.
 */
export function openAttachment(value: string) {
  try {
    if (isLegacyDataUrl(value)) {
      const [head, body] = value.split(",");
      const mime = head.match(/:(.*?);/)?.[1] ?? "application/octet-stream";
      const bin = atob(body);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      window.open(url, "_blank", "noopener");
      window.setTimeout(() => URL.revokeObjectURL(url), 60000);
    } else if (isFileId(value)) {
      fetch(fileViewUrl(value), { method: "HEAD" })
        .then((res) => {
          if (res.status === 410) {
            alert("Attachment file is missing from storage. Metadata is preserved; recovery is required.");
            return;
          }
          if (res.status !== 200) {
            alert("This attachment file is no longer available.");
            return;
          }
          window.open(fileViewUrl(value), "_blank", "noopener");
        })
        .catch(() => alert("This attachment file is no longer available."));
    } else {
      // Unknown format — try opening directly
      window.open(value, "_blank", "noopener");
    }
  } catch {
    /* ignore a broken attachment */
  }
}

function readAsArrayBuffer(file: File): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(new Error("read"));
    reader.readAsArrayBuffer(file);
  });
}

export default function ImageUpload({
  value = "",
  onChange,
  label = "Image",
  helperText = "PNG, JPG or WEBP · max 5 MB",
  disabled = false,
  maxSizeMB = 5,
  allowPdf = false,
  compact = false,
}: ImageUploadProps) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [previewKind, setPreviewKind] = useState<"unknown" | "image" | "pdf" | "file">("unknown");
  const [imageFailed, setImageFailed] = useState(false);
  const [uploaded, setUploaded] = useState<{ id: string; name: string; size: number } | null>(null);

  const attachmentName = uploaded?.id === value ? uploaded.name : "";
  const attachmentSize = uploaded?.id === value ? uploaded.size : 0;

  // Stored files are identified only by id, so classify them with a HEAD probe
  // before deciding whether a preview can be shown. Non-images never render an
  // <img> element, which avoids broken-image icons for PDFs and other files.
  useEffect(() => {
    let active = true;
    const t = setTimeout(() => {
      if (!active) return;
      setPreviewKind("unknown");
      setImageFailed(false);
      if (!isFileId(value)) return;
      fetch(fileViewUrl(value), { method: "HEAD" })
        .then((res) => {
          if (!active) return;
          const type = res.headers.get("content-type") ?? "";
          if (!res.ok) setPreviewKind("file");
          else if (type.includes("pdf")) setPreviewKind("pdf");
          else if (type.startsWith("image/")) setPreviewKind("image");
          else setPreviewKind("file");
        })
        .catch(() => { if (active) setPreviewKind("file"); });
    }, 0);
    return () => { active = false; clearTimeout(t); };
  }, [value]);

  async function processFile(file: File | undefined | null) {
    if (!file || disabled) return;

    const pdf = file.type === "application/pdf";
    if (pdf && !allowPdf) {
      setError("PDF files are not accepted here.");
      return;
    }
    if (!pdf && !file.type.startsWith("image/")) {
      setError(allowPdf ? "Select an image or a PDF file." : "Select an image file.");
      return;
    }
    if (file.size > maxSizeMB * 1024 * 1024) {
      setError(`File must be smaller than ${maxSizeMB} MB.`);
      return;
    }
    if (pdf && file.size > 1.5 * 1024 * 1024) {
      setError("PDF must be 1.5 MB or smaller.");
      return;
    }

    setError("");
    setBusy(true);
    try {
      const buffer = await readAsArrayBuffer(file);
      const res = await fetch("/api/uploads", {
        method: "POST",
        body: (() => {
          const fd = new FormData();
          fd.append("file", new Blob([buffer], { type: file.type }), file.name);
          return fd;
        })(),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: "Upload failed." }));
        setError(err.error || "Upload failed.");
        return;
      }
      const data = await res.json();
      if (data.ok && data.file) {
        setUploaded({ id: data.file.id, name: file.name, size: file.size });
        onChange(data.file.id);
      } else {
        setError(data.error || "Upload failed.");
      }
    } catch {
      setError("Could not upload this file. Please try another one.");
    } finally {
      setBusy(false);
    }
  }

  function handleInput(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    void processFile(file);
  }

  function handleDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault();
    setDragging(false);
    void processFile(event.dataTransfer.files?.[0]);
  }

  function handlePaste(event: ClipboardEvent<HTMLElement>) {
    const item = Array.from(event.clipboardData.items).find((i) => i.kind === "file");
    if (item) {
      event.preventDefault();
      void processFile(item.getAsFile());
    }
  }

  function onDropZoneKeyDown(e: KeyboardEvent<HTMLElement>) {
    if (e.target !== e.currentTarget || disabled) return;
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      inputRef.current?.click();
    }
  }

  const dropProps = {
    onDragOver: (e: DragEvent<HTMLElement>) => {
      e.preventDefault();
      if (!disabled) setDragging(true);
    },
    onDragLeave: () => setDragging(false),
    onDrop: handleDrop,
  };

  const thumb = compact ? "h-14 w-14" : "h-20 w-20";
  const viewUrl = isLegacyDataUrl(value) ? value : isFileId(value) ? fileViewUrl(value) : value;
  const previewIsImage =
    !imageFailed && (isImageDataUrl(value) || (isFileId(value) && previewKind === "image"));
  const previewIsPdf = isFileId(value) ? previewKind === "pdf" : value.startsWith("data:application/pdf");
  const previewAlt = attachmentName
    ? `Preview of ${attachmentName}`
    : `${label} attachment preview`;

  return (
    <div className="rc-upload space-y-2" onPaste={handlePaste}>
      <label htmlFor={inputId} className="block text-sm font-medium text-slate-700">
        {label}
      </label>

      {value ? (
        <div
          {...dropProps}
          onKeyDown={onDropZoneKeyDown}
          tabIndex={0}
          aria-label={`${label} attachment: press Enter to replace`}
          className={`flex items-center gap-3 rounded-2xl border bg-slate-50 p-3 outline-none transition focus:ring-2 focus:ring-[#2563EB]/15 ${dragging ? "border-[#93C5FD] bg-[#F8FBFF]" : "border-slate-200"}`}
        >
          {previewIsImage ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={viewUrl}
              alt={previewAlt}
              className={`${thumb} shrink-0 rounded-xl border border-slate-200 bg-white object-cover`}
              onError={() => { setImageFailed(true); setPreviewKind("file"); }}
            />
          ) : (
            <div
              className={`flex ${thumb} shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white ${previewIsPdf ? "text-[#EF4444]" : "text-slate-500"}`}
              aria-label={previewIsPdf ? "PDF attachment" : "Attached file"}
            >
              {previewIsPdf ? <FileText size={compact ? 22 : 30} /> : <Eye size={compact ? 22 : 30} />}
            </div>
          )}

          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-slate-800">
              {attachmentName || (previewIsImage ? "Image attached" : previewIsPdf ? "PDF attached" : "File attached")}
            </p>
            {attachmentName && <p className="text-xs text-slate-500">{formatFileSize(attachmentSize)} · Stored on server</p>}
            {!attachmentName && isFileId(value) && (
              <p className="text-xs text-slate-500">Stored on server</p>
            )}
            <div className="mt-1.5 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => openAttachment(value)}
                className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-slate-900"
              >
                <Eye size={13} /> View
              </button>
              {!disabled && (
                <button
                  type="button"
                  onClick={() => inputRef.current?.click()}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#1D4ED8] hover:text-[#1E40AF]"
                >
                  <Upload size={13} /> Replace
                </button>
              )}
            </div>
          </div>

          <button
            type="button"
            disabled={disabled}
            onClick={() => {
              if (!window.confirm("Remove this attachment? The saved file will be detached from this record.")) return;
              onChange("");
              setError("");
              setUploaded(null);
            }}
            className="rounded-xl p-2 text-[#EF4444] transition hover:bg-[#FEF2F2] disabled:opacity-40"
            aria-label="Remove file"
          >
            <Trash2 size={17} />
          </button>
        </div>
      ) : (
        <label
          htmlFor={inputId}
          {...dropProps}
          onKeyDown={onDropZoneKeyDown}
          tabIndex={0}
          className={`flex cursor-pointer items-center gap-3 rounded-2xl border border-dashed p-4 outline-none transition focus:ring-2 focus:ring-[#2563EB]/15 ${dragging ? "scale-[1.01] border-[#2563EB] bg-[#F8FBFF]" : "border-slate-300 bg-slate-50 hover:border-[#93C5FD] hover:bg-[#F8FBFF]/50"} ${disabled || busy ? "pointer-events-none opacity-60" : ""}`}
        >
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-white text-[#1D4ED8] shadow-sm">
            {busy ? <Loader2 size={20} className="animate-spin" /> : <ImagePlus size={20} />}
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-slate-700">
              {busy ? "Processing..." : dragging ? "Drop it here" : allowPdf ? "Upload image or PDF" : "Upload image"}
            </span>
            <span className="mt-0.5 block text-xs text-slate-500">
              {compact ? helperText : `${helperText} · drag & drop or paste (Ctrl+V)`}
            </span>
          </span>
        </label>
      )}

      <input
        ref={inputRef}
        id={inputId}
        type="file"
        accept={allowPdf ? "image/png,image/jpeg,image/webp,application/pdf" : "image/png,image/jpeg,image/webp"}
        onChange={handleInput}
        disabled={disabled || busy}
        className="sr-only"
      />

      {error && (
        <p role="alert" className="text-xs font-medium text-[#EF4444]">{error}</p>
      )}
    </div>
  );
}
