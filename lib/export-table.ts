/**
 * Builds export files from the rows shown on screen: an Excel sheet and a
 * print-ready page that the browser saves as PDF (so Bangla text is shaped
 * correctly by the browser's own fonts).
 */
import { neutralizeFormulaText } from "./csv-escape.ts";

export type ExportCell = string | number;
export type ExportRows = ExportCell[][];

/** File-name safe slug plus today's date, e.g. "assets-2026-12-25". */
export function exportFileName(base: string, date = new Date()): string {
  const slug = base.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "export";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${slug}-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * Excel cells: numbers stay numeric; text is written as plain text with any
 * formula trigger neutralized, so a cell can never run as a formula.
 */
export type SheetCell =
  | { value: number; type: NumberConstructor; fontWeight?: "bold" }
  | { value: string; type: StringConstructor; fontWeight?: "bold" };

export function sheetCells(rows: ExportRows): SheetCell[][] {
  return rows.map((r, i) => r.map((v): SheetCell => {
    const bold = i === 0 ? { fontWeight: "bold" as const } : {};
    return typeof v === "number" && Number.isFinite(v)
      ? { value: v, type: Number, ...bold }
      : { value: neutralizeFormulaText(String(v ?? "")), type: String, ...bold };
  }));
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

/** Excel sheet names: at most 31 characters and none of : \\ / ? * [ ] */
export function sheetName(title: string): string {
  return title.replace(/[:\\/?*[\]]/g, " ").replace(/\s+/g, " ").trim().slice(0, 31).trim() || "Sheet1";
}

/** Tables wider than this many columns print in landscape. */
export const LANDSCAPE_FROM_COLUMNS = 6;

/**
 * A self-contained print page: title, date, page numbers, a table heading that
 * repeats on every page, and landscape orientation for wide tables.
 */
export function buildPrintHtml(title: string, rows: ExportRows, fileName: string, printedAt = new Date()): string {
  const [head = [], ...body] = rows;
  const landscape = head.length > LANDSCAPE_FROM_COLUMNS;
  const when = printedAt.toLocaleString("en-GB", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const cell = (v: ExportCell) => esc(String(v ?? ""));
  const num = (v: ExportCell) => (typeof v === "number" ? ' class="num"' : "");
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${esc(fileName)}</title><style>
@page{size:A4 ${landscape ? "landscape" : "portrait"};margin:14mm 12mm 16mm;
@bottom-right{content:"Page " counter(page) " of " counter(pages);font:10px sans-serif;color:#475569}
@bottom-left{content:"${esc(title).replace(/"/g, "")} · ${esc(when)}";font:10px sans-serif;color:#475569}}
body{font-family:"Noto Sans Bengali","Nirmala UI","Vrinda","Segoe UI",Arial,sans-serif;color:#0f172a;margin:0}
h1{font-size:18px;margin:0 0 2px}.meta{font-size:11px;color:#475569;margin:0 0 10px}
table{width:100%;border-collapse:collapse;font-size:10.5px}thead{display:table-header-group}
th,td{border:1px solid #cbd5e1;padding:4px 6px;text-align:left;vertical-align:top;word-break:break-word}
th{background:#eef2f7}tr{break-inside:avoid}td.num{text-align:right;white-space:nowrap}
.hint{font:13px sans-serif;background:#fef9c3;border:1px solid #facc15;padding:8px 10px;margin:0 0 12px}
@media print{.hint{display:none}}
</style></head><body>
<p class="hint">In the print window, choose <b>Save as PDF</b> as the destination, then press Save.</p>
<h1>${esc(title)}</h1><p class="meta">Real Capita Group · Printed ${esc(when)} · ${body.length} row${body.length === 1 ? "" : "s"}</p>
<table><thead><tr>${head.map((h) => `<th>${cell(h)}</th>`).join("")}</tr></thead>
<tbody>${body.length ? body.map((r) => `<tr>${r.map((v) => `<td${num(v)}>${cell(v)}</td>`).join("")}</tr>`).join("") : `<tr><td colspan="${Math.max(1, head.length)}">No rows.</td></tr>`}</tbody></table>
</body></html>`;
}
