"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Download, FileSpreadsheet, FileText } from "lucide-react";
import { buildPrintHtml, exportFileName, sheetCells, sheetName, type ExportRows } from "../../lib/export-table";

const menuBtn = "flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left text-sm text-slate-700 hover:bg-slate-100 focus:bg-slate-100 focus:outline-none";

/** Saves the given rows (first row = headings) as an Excel file. */
export async function exportExcel(file: string, title: string, rows: ExportRows) {
  // The single-thread build does not start a Web Worker, so it works under the
  // site's Content-Security-Policy (blob: workers are not allowed).
  const { default: writeExcelFile } = await import("write-excel-file/universal-single-thread");
  const widths = (rows[0] ?? []).map((_, c) => ({ width: Math.min(48, Math.max(10, ...rows.slice(0, 200).map((r) => String(r[c] ?? "").length + 2))) }));
  const blob = await writeExcelFile(sheetCells(rows), { columns: widths, sheet: sheetName(title), stickyRowsCount: 1 }).toBlob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${exportFileName(file)}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Opens the browser print window with a print-ready page; the user picks "Save as PDF". */
export function exportPdf(file: string, title: string, rows: ExportRows) {
  const name = exportFileName(file);
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0";
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  const win = frame.contentWindow;
  if (!doc || !win) { frame.remove(); return; }
  doc.open();
  doc.write(buildPrintHtml(title, rows, name));
  doc.close();
  // Browsers use the page title as the suggested PDF file name.
  const pageTitle = document.title;
  document.title = name;
  const cleanup = () => { document.title = pageTitle; setTimeout(() => frame.remove(), 500); };
  win.addEventListener("afterprint", cleanup, { once: true });
  setTimeout(() => { win.focus(); win.print(); }, 150);
}

/** "Export" button with the two choices: Excel (.xlsx) and PDF. */
export default function ExportMenu({ title, file, rows, label = "Export", className }: {
  title: string; file: string; rows: ExportRows; label?: string; className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // The menu is drawn on the page body (fixed position) so a parent with
  // overflow: hidden, such as the page banners, cannot cut it off.
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  useEffect(() => {
    if (!open) return;
    const place = () => {
      const r = ref.current?.getBoundingClientRect();
      if (r) setPos({ top: r.bottom + 8, right: Math.max(8, window.innerWidth - r.right) });
    };
    place();
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent) { if (e.key === "Escape") setOpen(false); return; }
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !menuRef.current?.contains(t)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  async function excel() {
    setOpen(false); setBusy(true); setError("");
    try { await exportExcel(file, title, rows); } catch { setError("The Excel file could not be created. Please try again."); } finally { setBusy(false); }
  }

  return (
    <div ref={ref} className="relative inline-block">
      <button
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={busy}
        className={className ?? "rc-btn rc-btn-ghost inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm font-medium text-[#4B5563] transition disabled:cursor-not-allowed disabled:opacity-50"}
        onClick={() => setOpen(!open)}
      >
        <Download size={15} /> {busy ? "Preparing…" : label}
      </button>
      {open && pos && createPortal(
        <div ref={menuRef} role="menu" aria-label={`${label} ${title}`} style={{ position: "fixed", top: pos.top, right: pos.right }} className="z-[95] w-64 max-w-[calc(100vw-16px)] rounded-xl border border-slate-200 bg-white p-1.5 shadow-lg">
          <button type="button" role="menuitem" className={menuBtn} onClick={excel}>
            <FileSpreadsheet size={16} className="mt-0.5 text-emerald-600" /><span><b className="font-semibold">Excel (.xlsx)</b><span className="block text-xs text-slate-500">Download a spreadsheet</span></span>
          </button>
          <button type="button" role="menuitem" className={menuBtn} onClick={() => { setOpen(false); exportPdf(file, title, rows); }}>
            <FileText size={16} className="mt-0.5 text-rose-600" /><span><b className="font-semibold">PDF</b><span className="block text-xs text-slate-500">In the print window, choose &quot;Save as PDF&quot;</span></span>
          </button>
        </div>,
        document.body,
      )}
      {error && <p role="alert" className="mt-1 text-xs font-medium text-[#DC2626]">{error}</p>}
    </div>
  );
}
