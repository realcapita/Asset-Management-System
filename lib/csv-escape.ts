/**
 * Escapes a single CSV cell for export.
 *
 * Excel/LibreOffice treat cells whose text starts with `=`, `+`, `-`, `@`, TAB
 * or CR as formulas even when wrapped in quotes, so those cells get an
 * apostrophe prefix — the standard neutralization. Leading whitespace before
 * the trigger is skipped when detecting.
 *
 * Values are always quoted and embedded quotes are doubled (RFC 4180).
 */
export function escapeCsvCell(v: string | number | null | undefined): string {
  // Numeric cells (including negative stock movements and balances) must stay
  // numeric so spreadsheet SUM/AVERAGE work. Formula neutralisation applies
  // only to text, which is where CSV injection can actually occur.
  if (typeof v === "number" && Number.isFinite(v)) {
    return `"${String(v)}"`;
  }
  const safe = neutralizeFormulaText(String(v ?? ""));
  return `"${safe.replace(/"/g, '""')}"`;
}

/** Prefixes text that a spreadsheet would treat as a formula with an apostrophe. */
export function neutralizeFormulaText(s: string): string {
  return /^[\s]*[=+\-@\t\r\u0000]/u.test(s) ? `'${s}` : s;
}
