"use client";

import { Children, cloneElement, isValidElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, FormEvent, ReactElement, ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Activity, AlertTriangle, ArrowDownToLine, ArrowUpFromLine, BarChart3, ClipboardCheck, ClipboardList,
  Eye, Handshake, History, Package, Pencil, Plus, Power, Printer, RotateCcw, Search, Trash2, Truck, Undo2, X, Zap,
} from "lucide-react";
import AssetCodeBoxes from "./AssetCodeBoxes";
import { officeOptionLabel } from "../../lib/org-rules";
import ExportMenu from "./ExportMenu";
import ImageUpload, { openAttachment } from "./ImageUpload";
import { EmptyIllustration, ModuleHero } from "./AppVisuals";
import type { WorkspaceArtVariant } from "./AppVisuals";
import type {
  Perm, ActiveState, AppUser, Vendor, Client, ClientForm, ReceiptSource, ProductIdentityField,
  ItemType, Audience, Product, Receipt, RecipientType, Usage, Issue,
  ReturnDoc, AdjKind, Db, Result, Ctx,
} from "../../lib/inventory-ops";

// Import values for use within this module
import {
  EPS, todayStr, nowIso, makeId,
  num, round3, money, stockMap, pname, packText,
  recipientLabel, lowStock, deadStock, employeePossession, vendorReturnValue, vendorStats,
  normalizeDb, createReceipt, createIssue, createAdjustment, createVendorReturn,
  createStockTake, recordEmployeeReturn, acknowledgeIssue, reverseIssue, inspectReturn,
  markVendorCredit,
  createProduct, updateProduct, toggleProductStatus, isMeasuredUnit,
  cancelReceipt, nextProductCode, findProductByName,
  productIdentityErrors, deleteProduct, productDeleteBlocker, stockLevel, stockAlerts, createAssets, MAX_ASSETS_PER_REGISTRATION,
  createVendor, updateVendor, toggleVendorStatus,
  createClient, updateClient, toggleClientStatus, clientGifts,
  movementInRange, issuesInRange, employeeMovement, vendorMovement, damageSummary,
} from "../../lib/inventory-ops";

// Re-export types and values for page.tsx and other consumers
export type { Role, Perm, ActiveState, OfficeCategory, AppUser, Company, Department, Transfer, Employee, Vendor, ItemType, Audience, Product, ReceiptLine, Receipt, RecipientType, Usage, IssueLine, IssueStatus, Issue, Alloc, ReturnLine, ReturnStatus, ReturnDoc, AdjKind, Adjustment, Damage, AssetStatus, AssetCondition, AssetVerificationResult, AssetHistoryAction, AssetHistoryEntry, AssetVerification, Asset, AssetReport, AssetReportId, AssetReportRow, ApprovalKind, Approval, AuditEntry, LedgerType, LedgerEntry, Settings, Db, Result, Ctx } from "../../lib/inventory-ops";
export { ROLES, RANK, PERMS, DEFAULT_PERMS, EPS, DB_KEY, USER_KEY, pad, todayStr, nowIso, makeId, num, round3, money, fail, upd, withNo, led, stockMap, pname, packText, weightOf, recipientLabel, lowStock, deadStock, employeePossession, vendorReturnValue, vendorStats, seedDb, normalizeDb, createReceipt, createIssue, createAdjustment, createVendorReturn, createStockTake, recordEmployeeReturn, clearEmployeeLiability, acknowledgeIssue, reverseIssue, inspectReturn, markVendorCredit, routeApproval, decideApproval, createProduct, updateProduct, toggleProductStatus, createAsset, updateAsset, changeAssetStatus, assignAsset, transferAsset, returnAssetToStore, changeAssetCondition, verifyAsset, assetHolderLabel, nextAssetTag, ASSET_REPORTS, assetReport, assetRegisterReport, assetHolderReport, assetStatusConditionReport, assetVerificationReport, assetValueReport, createVendor, updateVendor, toggleVendorStatus, monthlyMovement, movementInRange, ledgerInRange, issuesInRange, receiptsInRange, damagesInRange, returnsInRange, employeeMovement, vendorMovement, damageSummary, stockValuation } from "../../lib/inventory-ops";
export type { MonthMovementRow } from "../../lib/inventory-ops";
export type { StockNotification } from "../../lib/stock-monitoring";
export { activeNotifications, unreadNotifications } from "../../lib/stock-monitoring";

/* =========================================================
   UI-ONLY HELPERS (use window/document — not in inventory-ops.ts)
   ========================================================= */

/** Opens a print-friendly issue slip (gate pass) in a new tab. */
export function printIssueSlip(db: Db, i: Issue) {
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
  const rows = i.lines
    .map((l) => {
      const p = db.products.find((x) => x.id === l.productId);
      return `<tr><td>${esc(p?.code ?? "")}</td><td>${esc(p?.name ?? "")}</td><td style="text-align:right">${l.qty} ${esc(p?.baseUnit ?? "")}</td></tr>`;
    })
    .join("");
  const w = window.open("", "_blank");
  if (!w) return;
  w.document.write(`<!doctype html><html><head><title>${esc(i.no)}</title><style>
    body{font-family:Arial,sans-serif;padding:32px;color:#0f172a}h1{margin:0;font-size:22px}
    table{width:100%;border-collapse:collapse;margin-top:16px}td,th{border:1px solid #cbd5e1;padding:8px;font-size:13px;text-align:left}
    .meta{display:grid;grid-template-columns:1fr 1fr;gap:6px 24px;margin-top:12px;font-size:13px}
    .sign{display:flex;justify-content:space-between;margin-top:72px;font-size:12px}.sign div{border-top:1px solid #0f172a;padding-top:6px;width:30%;text-align:center}
  </style></head><body>
    <h1>Real Capita · Issue Slip</h1><p style="margin:4px 0 0;color:#475569">${esc(i.no)} · ${esc(i.date)}</p>
    <div class="meta"><div><b>Recipient:</b> ${esc(recipientLabel(db, i))}</div><div><b>Use:</b> ${esc(i.usage)}</div>
    <div><b>Event / purpose:</b> ${esc(i.event || i.purpose || "-")}</div><div><b>Handover:</b> ${esc(i.handover)}${i.intermediary ? ` (${esc(i.intermediary)})` : ""}</div>
    <div><b>Issued by:</b> ${esc(i.issuedBy)}</div><div><b>Status:</b> ${esc(i.status)}</div></div>
    <table><thead><tr><th>Code</th><th>Product</th><th style="text-align:right">Quantity</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="sign"><div>Issued by</div><div>Received by</div><div>Approved by</div></div>
  </body></html>`);
  w.document.close();
  w.focus();
  w.print();
}

/* =========================================================
   UI KIT (shared by all modules)
   Motion classes are defined in app/globals.css.
   ========================================================= */

export const fadeIn = "rc-fade rc-page-enter";
export const inputCls =
  "rc-input w-full rounded-xl border border-[#E5E7EB] bg-white px-3 py-2.5 text-sm text-[#1F2937] outline-none transition placeholder:text-[#9CA3AF] focus:border-[#2563EB] focus:ring-4 focus:ring-[#2563EB]/12 disabled:cursor-not-allowed disabled:bg-[#F3F4F6] disabled:text-[#9CA3AF]";
export const btnPrimary =
  "rc-btn rc-btn-primary inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2 text-sm font-semibold text-white shadow-sm transition disabled:cursor-not-allowed disabled:opacity-50";
export const btnGhost =
  "rc-btn rc-btn-ghost inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#E5E7EB] px-3 py-2 text-sm font-medium text-[#4B5563] transition disabled:cursor-not-allowed disabled:opacity-50";
export const btnDanger =
  "rc-btn rc-btn-danger inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#FECACA] px-3 py-2 text-sm font-medium text-[#DC2626] transition disabled:cursor-not-allowed disabled:opacity-50";
export const td = "px-3 py-3 align-top";

type FormEl = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
export function bind<T extends object>(form: T, set: (f: T) => void, key: keyof T & string) {
  return {
    value: String((form as Record<string, unknown>)[key] ?? ""),
    onChange: (e: ChangeEvent<FormEl>) => set({ ...form, [key]: e.target.value }),
  };
}

export function Field({ label, children, className = "" }: { label: string; children: ReactNode; className?: string }) {
  // The visible label is not linked with htmlFor everywhere, so give a single
  // form control an accessible name automatically.
  const control =
    Children.count(children) === 1 && isValidElement(children) && !(children.props as { "aria-label"?: string })["aria-label"]
      ? cloneElement(children as ReactElement<Record<string, unknown>>, { "aria-label": label })
      : children;
  return (
    <div className={className}>
      <label className="rc-field-label mb-1.5 block text-sm font-medium text-slate-700">{label}</label>
      {control}
    </div>
  );
}

export function Badge({ children }: { children: ReactNode }) {
  const v = String(children).toLowerCase();
  const tone = /reject|lost|damag|left|inactive|disposed|reversed|low|dead|expired/.test(v)
    ? "bg-[#FEF2F2] text-[#DC2626] ring-[#FECACA]"
    : /pending|await|inspection|repair|poor|expiring|fair/.test(v)
      ? "bg-[#FFFBEB] text-[#B45309] ring-[#FDE68A]"
      : /active|received|approved|complete|applied|credited|acknowledged|assigned|issued|good|new|returned|in store|yes|always|granted/.test(v)
        ? "bg-[#ECFDF5] text-[#047857] ring-[#A7F3D0]"
        : "bg-[#F3F4F6] text-[#374151] ring-[#E5E7EB]";
  return <span className={`rc-badge inline-flex whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${tone}`}>{children}</span>;
}

export function Section({ title, subtitle, action, eyebrow }: { title: string; subtitle?: string; action?: ReactNode; eyebrow?: string }) {
  return (
    <div className={`rc-section flex flex-col justify-between gap-3 sm:flex-row sm:items-center ${fadeIn}`}>
      <div className="min-w-0">
        {eyebrow && <p className="rc-section-kicker">{eyebrow}</p>}
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-slate-500">{subtitle}</p>}
      </div>
      {action && <div className="flex flex-wrap gap-2">{action}</div>}
    </div>
  );
}

/** Presentational workflow rail; describes the real workflow, never a control. */
export function ProcessRail({ steps, label = "Workflow" }: { steps: string[]; label?: string }) {
  return (
    <div className="rc-process-rail" aria-label={label}>
      {steps.map((s, i) => (
        <div key={s} className="rc-process-step">
          <span>{i + 1}</span>
          <p>{s}</p>
        </div>
      ))}
    </div>
  );
}

export function Card({ title, subtitle, action, children, dialog, onClose }: {
  title?: string; subtitle?: string; action?: ReactNode; children: ReactNode; dialog?: boolean; onClose?: () => void;
}) {
  const nodeRef = useRef<HTMLElement | null>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    if (!dialog || !nodeRef.current) return;
    const node = nodeRef.current;
    const restoreTo = document.activeElement as HTMLElement | null;
    const focusables = () =>
      Array.from(node.querySelectorAll<HTMLElement>(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )).filter((el) => el.getAttribute("aria-hidden") !== "true");
    focusables()[0]?.focus();
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        if (closeRef.current) {
          ev.preventDefault();
          closeRef.current();
        } else {
          const closeButton = node.querySelector<HTMLButtonElement>('button[aria-label="Close"]');
          if (closeButton) { ev.preventDefault(); closeButton.click(); }
        }
        return;
      }
      if (ev.key !== "Tab") return;
      const list = focusables();
      if (!list.length) return;
      const first = list[0];
      const last = list[list.length - 1];
      if (!node.contains(document.activeElement)) {
        ev.preventDefault();
        (ev.shiftKey ? last : first).focus();
      } else if (ev.shiftKey && document.activeElement === first) {
        ev.preventDefault();
        last.focus();
      } else if (!ev.shiftKey && document.activeElement === last) {
        ev.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      restoreTo?.focus();
    };
  }, [dialog]);
  return (
    <section
      ref={nodeRef}
      className={`rc-card rounded-2xl border border-slate-200 bg-white p-5 shadow-sm ${fadeIn}`}
      {...(dialog ? { role: "dialog", "aria-label": title ?? "Dialog" } : {})}
    >
      {(title || action) && (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div>
            {title && <h2 className="font-semibold text-slate-900">{title}</h2>}
            {subtitle && <p className="mt-1 text-xs text-slate-500">{subtitle}</p>}
          </div>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/** Smoothly counts a number up to its value. */
export function CountUp({ value, format }: { value: number; format?: (n: number) => string }) {
  const [shown, setShown] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    if (typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      from.current = value;
      const raf = requestAnimationFrame(() => setShown(value));
      return () => cancelAnimationFrame(raf);
    }
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const step = (t: number) => {
      const p = Math.min(1, (t - start) / 700);
      const cur = a + (value - a) * (1 - Math.pow(1 - p, 3));
      from.current = cur;
      setShown(cur);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{(format ?? ((n: number) => Math.round(n).toLocaleString()))(shown)}</>;
}

export type Tone = "blue" | "amber" | "rose" | "emerald" | "violet";

export function Stat({
  title, value, detail, tone = "blue", icon, format, onClick,
}: { title: string; value: string | number; detail?: string; tone?: Tone; icon?: ReactNode; format?: (n: number) => string; onClick?: () => void }) {
  const content = (
    <>
      <div className="flex items-center justify-between gap-3">
        <p className="rc-stat-title">{title}</p>
        <span className="rc-stat-icon" data-tone={tone}>{icon ?? <Activity size={18} />}</span>
      </div>
      <p className="rc-stat-value mt-3 break-words">
        {typeof value === "number" ? <CountUp value={value} format={format} /> : value}
      </p>
      {detail && <p className="rc-stat-detail mt-2">{detail}</p>}
    </>
  );
  const cls = `rc-stat ${fadeIn}`;
  return onClick ? (
    <button type="button" onClick={onClick} className={cls}>{content}</button>
  ) : (
    <div className={cls}>{content}</div>
  );
}

export function Empty({ text, tone = "blue" }: { text: string; tone?: "blue" | "amber" | "rose" | "emerald" | "violet" }) {
  return (
    <div className={`rc-empty ${fadeIn}`}>
      <EmptyIllustration tone={tone} />
      <p>{text}</p>
    </div>
  );
}

function isFileId(value: string) { return /^[0-9a-fA-F-]{36}$/.test(value); }
function isDataUrl(value: string) { return value.startsWith("data:"); }
export function resolveImageSrc(src?: string | null): string {
  const v = String(src ?? "").trim();
  if (!v) return "";
  if (isDataUrl(v)) return v;
  if (isFileId(v)) return `/api/uploads/${encodeURIComponent(v)}`;
  if (v.startsWith("/api/uploads/") || v.startsWith("http://") || v.startsWith("https://") || v.startsWith("/")) return v;
  return "";
}

export function ImageLightbox({ src, alt, onClose }: { src: string; alt: string; onClose: () => void }) {
  const resolved = resolveImageSrc(src);
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!resolved) return;
    const node = ref.current;
    const previous = document.activeElement as HTMLElement | null;
    const focusables = () => Array.from(node?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])'
    ) ?? []);
    focusables()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const items = focusables();
      if (!items.length) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (!node?.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [resolved, onClose]);
  if (!resolved) return null;
  const layer = (
    <div ref={ref} data-modal-layer="lightbox" className="rc-overlay fixed inset-0 z-[90] flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-label={alt} onClick={onClose}>
      <div className="rc-dialog relative max-h-full max-w-5xl overflow-hidden rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <button aria-label="Close image preview" className="absolute right-3 top-3 z-10 rounded-full bg-white/95 p-2 text-slate-700 shadow" onClick={onClose}><X size={18} /></button>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={resolved} alt={alt} className="max-h-[85vh] max-w-full rounded-2xl bg-white object-contain shadow-2xl" />
      </div>
    </div>
  );
  return typeof document === "undefined" ? null : createPortal(layer, document.body);
}

export function Img({ src, alt, className = "h-12 w-12", preview = false }: { src?: string | null; alt: string; className?: string; preview?: boolean }) {
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const resolved = !failed ? resolveImageSrc(src) : "";
  const box = `rc-thumb flex shrink-0 items-center justify-center overflow-hidden rounded-xl border border-slate-200 bg-slate-50 ${className}`;
  if (!resolved) {
    return <div className={box} aria-label={`${alt} image placeholder`}><Package size={18} className="text-slate-400" /></div>;
  }
  const img = (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={resolved} alt={alt} className="h-full w-full object-cover" onError={() => setFailed(true)} loading="lazy" />
  );
  if (preview) {
    return (
      <>
        <button type="button" className={`${box} cursor-zoom-in hover:ring-2 hover:ring-[#2563EB]/20`} onClick={() => setOpen(true)} aria-label={`Preview ${alt}`}>
          {img}
        </button>
        {open && <ImageLightbox src={String(src ?? "")} alt={alt} onClose={() => setOpen(false)} />}
      </>
    );
  }
  return <div className={box}>{img}</div>;
}

export function Table({ heads, children, min = 900, empty }: { heads: string[]; children: ReactNode; min?: number; empty?: string }) {
  const hasRows = Array.isArray(children) ? children.length > 0 : Boolean(children);
  return (
    <div className="rc-table overflow-x-auto rounded-xl" role="region" aria-label="Scrollable data table" tabIndex={0}>
      <table className="w-full text-left text-sm" style={{ minWidth: min }}>
        <thead className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
          <tr>{heads.map((h) => <th key={h} className="px-3 py-3 font-semibold">{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-slate-100">{children}</tbody>
      </table>
      {!hasRows && empty && <Empty text={empty} />}
    </div>
  );
}

export function Notice({ children, tone = "blue" }: { children: ReactNode; tone?: "blue" | "amber" }) {
  const t = tone === "blue" ? "border-[#BFDBFE] bg-[#EFF6FF] text-[#1E40AF]" : "border-[#FDE68A] bg-[#FFFBEB] text-[#B45309]";
  return <div className={`rc-notice rounded-xl border px-4 py-3 text-sm leading-6 ${t} ${fadeIn}`}>{children}</div>;
}

export function SearchBox({ value, onChange, placeholder = "Search..." }: { value: string; onChange: (v: string) => void; placeholder?: string }) {
  return (
    <div className="relative">
      <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
      <input aria-label={placeholder} className={`${inputCls} pl-9`} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
    </div>
  );
}

export function Tabs<T extends string>({
  tabs, value, onChange,
}: { tabs: { id: T; label: string; icon: typeof Package; badge?: number }[]; value: T; onChange: (t: T) => void }) {
  return (
    <div className="rc-tabs flex gap-1 overflow-x-auto rounded-2xl border border-slate-200 bg-white p-1.5 shadow-sm">
      {tabs.map((t) => {
        const Icon = t.icon;
        const on = value === t.id;
        return (
          <button
            key={t.id}
            onClick={() => onChange(t.id)}
            className={`inline-flex shrink-0 items-center gap-2 rounded-xl px-4 py-2 text-sm font-medium transition ${
              on ? "rc-tab-active bg-white text-[#1F2937] shadow-sm" : "text-[#4B5563] hover:bg-white/70 hover:text-[#1F2937]"
            }`}
          >
            <Icon size={16} />
            {t.label}
            {!!t.badge && <span className={`rounded-full px-1.5 text-xs font-bold ${on ? "bg-[#EFF6FF] text-[#1D4ED8]" : "bg-[#F3F4F6] text-[#4B5563]"}`}>{t.badge}</span>}
          </button>
        );
      })}
    </div>
  );
}

/* ---------- multi-product line editor ---------- */

export type FormLine = { productId: string; qty: string; mode: "unit" | "pack"; price: string; condition: string };
export const blankLine = (condition = ""): FormLine => ({ productId: "", qty: "1", mode: "unit", price: "", condition });
export const toBase = (l: FormLine, products: Product[]) => {
  const p = products.find((x) => x.id === l.productId);
  const q = num(l.qty);
  return round3(l.mode === "pack" && p && p.packSize > 0 ? q * p.packSize : q);
};

export function LineEditor({
  lines, setLines, products, stock, showPrice, conditions, defaultCondition = "",
}: {
  lines: FormLine[]; setLines: (l: FormLine[]) => void; products: Product[]; stock?: Record<string, number>;
  showPrice?: boolean; conditions?: string[]; defaultCondition?: string;
}) {
  const set = (i: number, patch: Partial<FormLine>) => setLines(lines.map((l, k) => (k === i ? { ...l, ...patch } : l)));
  return (
    <div className="space-y-2">
      {lines.map((l, i) => {
        const p = products.find((x) => x.id === l.productId);
        return (
          <div key={i} className={`grid gap-2 rounded-xl border border-[#E5E7EB] bg-[#F9FAFB] p-3 sm:grid-cols-12 ${fadeIn}`}>
            {/* Product on its own line; quantity etc. below. */}
            <select aria-label={`Product line ${i + 1}`} className={`${inputCls} sm:col-span-11`} value={l.productId} onChange={(e) => set(i, { productId: e.target.value, mode: "unit" })}>
              <option value="">Select product</option>
              {products.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.code} — {x.name}{stock ? ` (${stock[x.id] ?? 0} ${x.baseUnit})` : ""}
                </option>
              ))}
            </select>
            <button type="button" aria-label="Remove line" className={`${btnDanger} sm:col-span-1`} disabled={lines.length === 1} onClick={() => setLines(lines.filter((_, k) => k !== i))}>
              <X size={15} />
            </button>
            <input aria-label={`Quantity line ${i + 1}`} type="number" min="0" step="any" className={`${inputCls} sm:col-span-4`} value={l.qty} onChange={(e) => set(i, { qty: e.target.value })} placeholder="Qty" />
            <select aria-label={`Unit line ${i + 1}`} className={`${inputCls} sm:col-span-4`} value={l.mode} disabled={!p || !(p.packSize > 0)} onChange={(e) => set(i, { mode: e.target.value as "unit" | "pack" })}>
              <option value="unit">{p?.baseUnit ?? "Unit"}</option>
              {p && p.packSize > 0 && <option value="pack">{p.packUnit} ({p.packSize})</option>}
            </select>
            {conditions && (
              <select aria-label={`Condition line ${i + 1}`} className={`${inputCls} sm:col-span-4`} value={l.condition} onChange={(e) => set(i, { condition: e.target.value })}>
                {conditions.map((c) => <option key={c}>{c}</option>)}
              </select>
            )}
            {showPrice && <input aria-label={`Unit price line ${i + 1}`} type="number" min="0" step="any" className={`${inputCls} sm:col-span-4`} value={l.price} onChange={(e) => set(i, { price: e.target.value })} placeholder="Price per unit (BDT)" />}
          </div>
        );
      })}
      <button type="button" className={btnGhost} onClick={() => setLines([...lines, blankLine(defaultCondition)])}>
        <Plus size={15} /> Add product line
      </button>
    </div>
  );
}

/* =========================================================
   INVENTORY MODULE
   ========================================================= */

type Tab = "overview" | "products" | "receiving" | "distribution" | "returns" | "vendors" | "clients" | "ledger" | "stocktake" | "reports";

export default function InventoryManagement({ ctx }: { ctx: Ctx }) {
  // The page remounts this component with a new key for each product focus
  // request, so the catalogue is the correct initial tab for those visits.
  const [tab, setTab] = useState<Tab>(() => {
    if (ctx.focusProductId) return "products";
    const requested = (ctx.inventoryTab ?? "overview") as Tab;
    // A shortcut must never open a tab the user cannot see.
    return requested === "reports" && !ctx.can("report.view") ? "overview" : requested;
  });
  const { db, stock } = ctx;
  const tabs: { id: Tab; label: string; icon: typeof Package; badge?: number }[] = [
    { id: "overview", label: "Overview", icon: Activity },
    { id: "products", label: "Products", icon: Package, badge: lowStock(db, stock).length },
    { id: "receiving", label: "Receiving", icon: ArrowDownToLine },
    { id: "distribution", label: "Distribution", icon: ArrowUpFromLine, badge: db.issues.filter((i) => i.status === "Awaiting Acknowledgement").length },
    { id: "returns", label: "Returns", icon: RotateCcw, badge: db.returns.filter((r) => r.status === "Pending Inspection").length },
    { id: "vendors", label: "Vendors", icon: Truck },
    { id: "clients", label: "Clients", icon: Handshake },
    { id: "ledger", label: "Stock History", icon: History },
    { id: "stocktake", label: "Stock Take", icon: ClipboardCheck },
    ...(ctx.can("report.view") ? [{ id: "reports" as Tab, label: "Reports", icon: BarChart3 }] : []),
  ];
  const ART: Record<Tab, WorkspaceArtVariant> = {
    overview: "inventory",
    products: "inventory",
    receiving: "receiving",
    distribution: "distribution",
    returns: "returns",
    vendors: "vendors",
    clients: "distribution",
    ledger: "history",
    stocktake: "stocktake",
    reports: "reports",
  };
  const MODULE: Record<Tab, string> = {
    overview: "inventory",
    products: "inventory",
    receiving: "receiving",
    distribution: "distribution",
    returns: "returns",
    vendors: "vendors",
    clients: "distribution",
    ledger: "history",
    stocktake: "stocktake",
    reports: "reports",
  };
  const lowCount = lowStock(db, stock).length;

  return (
    <div className="space-y-6" data-rc-module={MODULE[tab]}>
      <ModuleHero
        eyebrow="Inventory workspace"
        title="Inventory Management"
        description="Products, receiving with challan, distribution, returns, vendors, stock history and reports."
        artVariant={ART[tab]}
        tags={[
          `${db.products.filter((p) => p.status === "Active").length} active products`,
          `${lowCount} below minimum`,
          `${db.receipts.length} receipts · ${db.issues.length} issues`,
        ]}
      />
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      <div key={tab} className={`space-y-6 ${fadeIn}`}>
        {tab === "overview" && <OverviewTab ctx={ctx} go={setTab} />}
        {tab === "products" && <ProductsTab ctx={ctx} />}
        {tab === "receiving" && <ReceivingTab ctx={ctx} />}
        {tab === "distribution" && <DistributionTab ctx={ctx} />}
        {tab === "returns" && <ReturnsTab ctx={ctx} />}
        {tab === "vendors" && <VendorsTab ctx={ctx} />}
        {tab === "clients" && <ClientsTab ctx={ctx} />}
        {tab === "ledger" && <LedgerTab ctx={ctx} />}
        {tab === "stocktake" && <StockTakeTab ctx={ctx} />}
        {tab === "reports" && <ReportsTab ctx={ctx} />}
      </div>
    </div>
  );
}

/* ---------- overview ---------- */

function OverviewTab({ ctx, go }: { ctx: Ctx; go: (t: Tab) => void }) {
  const { db, stock, can } = ctx;
  const low = lowStock(db, stock);
  const alerts = stockAlerts(db, stock);
  const dead = deadStock(db, stock);
  const canSeeCost = can("product.manage");
  const value = canSeeCost ? db.products.reduce((s, p) => s + (stock[p.id] ?? 0) * (p.unitCost ?? 0), 0) : 0;
  const awaiting = db.issues.filter((i) => i.status === "Awaiting Acknowledgement").length;
  const inspect = db.returns.filter((r) => r.status === "Pending Inspection").length;
  const pending = db.approvals.filter((a) => a.status === "Pending").length;
  const rows: { t: string; n: number; tab?: Tab; go?: () => void }[] = [
    { t: "Issues awaiting employee acknowledgement", n: awaiting, tab: "distribution" as Tab },
    { t: "Returns pending inspection", n: inspect, tab: "returns" as Tab },
    { t: "Requests pending approval", n: pending, go: ctx.goApprovals },
    { t: "Products at or below minimum stock", n: low.length, tab: "products" as Tab },
    { t: "Dead / slow-moving products", n: dead.length, tab: ctx.can("report.view") ? ("reports" as Tab) : ("products" as Tab) },
  ];
  const quick = [
    { label: "Receive stock", icon: ArrowDownToLine, tab: "receiving" as Tab },
    { label: "Distribute", icon: ArrowUpFromLine, tab: "distribution" as Tab },
    { label: "Record return", icon: RotateCcw, tab: "returns" as Tab },
    { label: "Stock take", icon: ClipboardCheck, tab: "stocktake" as Tab },
  ];
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {quick.map((q) => {
          const Icon = q.icon;
          return (
            <button key={q.label} onClick={() => go(q.tab)} className="rc-quick group flex items-center gap-3 rounded-2xl border border-slate-200 bg-white p-4 text-left shadow-sm transition hover:-translate-y-0.5 hover:border-[#BFDBFE] hover:shadow-md">
              <span className="rounded-xl bg-[#EFF6FF] p-2.5 text-[#1D4ED8] transition group-hover:bg-[#2563EB] group-hover:text-white"><Icon size={18} /></span>
              <span className="flex-1 text-sm font-semibold text-slate-800">{q.label}</span>
              <Zap size={15} className="text-slate-300 group-hover:text-[#2563EB]" />
            </button>
          );
        })}
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat title="Active Products" value={db.products.filter((p) => p.status === "Active").length} detail={`${db.products.length} total records`} icon={<Package size={18} />} />
        {canSeeCost && <Stat title="Stock Value" value={value} format={money} detail="Quantity × latest unit cost" tone="violet" icon={<BarChart3 size={18} />} />}
        <Stat title="Low Stock" value={low.length} detail="At or below minimum" tone="amber" icon={<AlertTriangle size={18} />} />
        <Stat title="Dead Stock" value={dead.length} detail={`No issue for ${db.settings.deadStockDays}+ days`} tone="rose" icon={<History size={18} />} />
      </div>
      <div className="grid gap-6 xl:grid-cols-2">
        <Card title="Pending Actions" subtitle="Items that need follow-up">
          <div className="space-y-2">
            {rows.map((r) => (
              <button
                key={r.t}
                disabled={!r.go && !r.tab}
                onClick={() => (r.go ? r.go() : r.tab ? go(r.tab) : undefined)}
                className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-200 p-3 text-left text-sm transition hover:border-[#BFDBFE] hover:bg-[#F8FBFF]/60 disabled:cursor-default disabled:hover:border-slate-200 disabled:hover:bg-transparent"
              >
                <span className="font-medium text-slate-700">{r.t}</span>
                <span className={`rounded-lg px-3 py-1 text-sm font-semibold ${r.n > 0 ? "bg-[#FEF3C7] text-[#B45309]" : "bg-slate-100 text-slate-600"}`}>{r.n}</span>
              </button>
            ))}
          </div>
        </Card>
        <Card title="Low Stock Alerts" subtitle="Red at minimum, amber at mid level" action={<AlertTriangle size={20} className="text-[#F59E0B]" />}>
          {alerts.length === 0 ? <Empty text="No low-stock products right now." /> : (
            <div className="space-y-2">
              {alerts.map((a) => (
                <div key={a.product.id} className={`flex items-center justify-between rounded-xl p-3 text-sm ${a.level === "min" ? "bg-[#FEF2F2]" : "bg-[#FFFBEB]"}`}>
                  <div><p className="font-semibold text-slate-800">{a.product.name}</p><p className="text-xs text-slate-500">{a.product.code} · min {a.product.minStock}{a.product.midStock ? ` · mid ${a.product.midStock}` : ""} {a.product.baseUnit}</p></div>
                  <span className={`font-semibold ${a.level === "min" ? "text-[#DC2626]" : "text-[#B45309]"}`}>{a.qty} {a.product.baseUnit}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
      <Card title="Recent Stock Activity">
        <Table heads={["Date", "Product", "Type", "Change", "Reference", "Party"]} min={700} empty="No transactions yet.">
          {[...db.ledger].sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8).map((e) => (
            <tr key={e.id} className="hover:bg-slate-50">
              <td className={td}>{e.date}</td>
              <td className={`${td} font-medium`}>{pname(db, e.productId)}</td>
              <td className={td}>{e.type}</td>
              <td className={`${td} font-semibold ${e.qty < 0 ? "text-[#EF4444]" : "text-[#10B981]"}`}>{e.qty > 0 ? "+" : ""}{e.qty}</td>
              <td className={td}>{e.ref}</td>
              <td className={td}>{e.party}</td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}

/* ---------- products ---------- */

const DEFAULT_CATEGORIES = ["Stationery", "IT Equipment", "Furniture", "Gift Items", "Office Supplies", "Promotional", "Other"];
const UNITS = ["Piece", "Ream", "Box", "Pack", "Kg", "Liter", "Set", "Roll", "Dozen"];

// Opening stock = units per pack × total packs + loose units (0 by default).
const blankProduct = {
  code: "", name: "", category: "Stationery", itemType: "Consumable", intendedFor: "General", baseUnit: "Piece",
  packSize: "1", totalPacks: "0", looseUnits: "0", minStock: "5", midStock: "10", unitCost: "0",
  vendorId: "", location: "Main Store", status: "Active", image: "",
  /** Office the units belong to; only used when registering reusable assets. */
  companyId: "",
};

function ProductsTab({ ctx }: { ctx: Ctx }) {
  const { db, stock, can, run, user, notify } = ctx;
  const allowed = can("product.manage");
  const focused = ctx.focusProductId ? db.products.find((p) => p.id === ctx.focusProductId) : undefined;
  const [show, setShow] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [detail, setDetail] = useState<string | null>(focused?.id ?? null);
  const [f, setF] = useState(blankProduct);
  const [q, setQ] = useState(focused ? `${focused.code} ${focused.name}`.trim() : "");
  const [status, setStatus] = useState("All");
  const [cat, setCat] = useState("All");
  const [hist, setHist] = useState<string | null>(null);
  const detailRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!detail) return;
    const node = detailRef.current;
    const previous = document.activeElement as HTMLElement | null;
    const focusables = () => Array.from(node?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    ) ?? []);
    focusables()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      // A lightbox opened from the detail view is the topmost layer.
      if (document.querySelector('[data-modal-layer="lightbox"]')) return;
      if (e.key === "Escape") {
        e.preventDefault();
        setDetail(null);
        return;
      }
      if (e.key !== "Tab") return;
      const items = focusables();
      if (!items.length) {
        e.preventDefault();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (!node?.contains(document.activeElement)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [detail]);
  const categories = useMemo(() => Array.from(new Set([...DEFAULT_CATEGORIES, ...db.products.map((p) => p.category)])), [db.products]);
  // Base units: the standard list plus any unit already used by a product.
  const units = useMemo(() => Array.from(new Set([...UNITS, ...db.products.map((p) => p.baseUnit).filter(Boolean)])), [db.products]);
  const [customUnit, setCustomUnit] = useState<string | null>(null);
  // Missing / duplicate code and name, shown under each field.
  const [errors, setErrors] = useState<Partial<Record<ProductIdentityField, string>>>({});
  // A never-used product being deleted (with its reason).
  const [deleting, setDeleting] = useState<{ product: Product; reason: string } | null>(null);
  // Asset codes typed for reusable units (one per unit).
  const [assetCodes, setAssetCodes] = useState<string[]>([""]);
  // Form helpers: measured units (Kg, Liter) allow decimals; counted units do not.
  const measured = isMeasuredUnit(f.baseUnit);
  const reusable = f.itemType === "Reusable Asset" && !editing;
  const unitLocked = Boolean(editing && db.ledger.some((e) => e.productId === editing));
  const editingProduct = editing ? db.products.find((p) => p.id === editing) : undefined;
  const vendorChoices = db.vendors.filter((v) => v.status === "Active" || v.id === editingProduct?.vendorId);
  const offices = db.companies.filter((c) => c.status === "Active");
  const hint = (text: string) => <p className="mt-1 text-xs text-slate-500">{text}</p>;
  const errorText = (key: ProductIdentityField) => errors[key] && <p id={`product-${key}-error`} role="alert" className="mt-1 text-xs font-medium text-[#DC2626]">{errors[key]}</p>;
  const totalUnits = round3(Math.max(0, num(f.packSize)) * Math.max(0, num(f.totalPacks)) + Math.max(0, num(f.looseUnits)));

  function openNew() {
    setEditing(null);
    setF({ ...blankProduct, companyId: offices.length === 1 ? offices[0].id : "" });
    setAssetCodes([""]);
    setCustomUnit(null);
    setErrors({});
    setShow(true);
  }
  function edit(p: Product) {
    setEditing(p.id);
    setF({
      ...blankProduct,
      code: p.code, name: p.name, category: p.category, itemType: p.itemType, intendedFor: p.intendedFor, baseUnit: p.baseUnit,
      packSize: String(p.packSize), minStock: String(p.minStock), midStock: String(p.midStock ?? 0), unitCost: String(p.unitCost), vendorId: p.vendorId,
      location: p.location, status: p.status, image: p.image,
    });
    setCustomUnit(null);
    setErrors({});
    setShow(true);
  }
  function reset() {
    setEditing(null);
    setF(blankProduct);
    setCustomUnit(null);
    setErrors({});
    setShow(false);
  }
  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (reusable) { registerReusable(); return; }
    // Code and name: required and unique; each problem is shown under its field.
    const found = productIdentityErrors(db, f, editing);
    if (found.code || found.name) {
      setErrors(found);
      notify(`Please fix ${[found.code && "Product Code", found.name && "Product Name"].filter(Boolean).join(" and ")}: see the message under the field.`, "error");
      document.querySelector<HTMLInputElement>(found.code ? "[aria-label='Product Code *']" : "[aria-label='Product Name *']")?.focus();
      return;
    }
    setErrors({});
    const payload: Parameters<typeof createProduct>[2] & { openingStock: number } = {
      code: f.code, name: f.name, category: f.category, itemType: f.itemType as ItemType,
      intendedFor: f.intendedFor as Audience, baseUnit: f.baseUnit.trim(),
      // Pack type and weight are no longer asked for; existing values are kept.
      packUnit: editingProduct?.packUnit || "Pack", unitWeightKg: editingProduct?.unitWeightKg ?? 0,
      packSize: Math.max(0, num(f.packSize)),
      minStock: Math.max(0, num(f.minStock)), midStock: Math.max(0, num(f.midStock)), unitCost: Math.max(0, num(f.unitCost)),
      vendorId: f.vendorId, location: f.location.trim(), status: f.status as ActiveState,
      image: f.image, openingStock: editing ? 0 : totalUnits,
    };
    const ok = run(
      (d) => editing
        ? updateProduct(d, editing, payload)
        : createProduct(d, user, payload),
      { module: "Products", action: editing ? "Update product" : "Create product", detail: `${payload.code} ${payload.name}` }
    );
    if (ok) {
      if (!editing) notify(totalUnits > 0 ? `${payload.name.trim()} created with ${totalUnits} ${payload.baseUnit} in stock.` : `${payload.name.trim()} created with 0 stock. Add stock later through Inventory → Receiving.`);
      reset();
    }
  }

  /** "Reusable Asset": each unit goes into the Asset Register with its own asset code. */
  function registerReusable() {
    const name = f.name.trim();
    if (!name) { setErrors({ name: "Product name is required." }); notify("Please fix Product Name: see the message under the field.", "error"); return; }
    if (!f.companyId) { notify("Choose the office these assets belong to.", "error"); return; }
    if (totalUnits < 1) { notify("Enter how many units you have (units per pack × total packs + loose units).", "error"); return; }
    let message = "";
    const ok = run(
      (d) => {
        const r = createAssets(d, user, {
          name, category: f.category.trim() || "General", serial: "", vendorId: f.vendorId, companyId: f.companyId,
          purchaseDate: "", warrantyUntil: "", cost: Math.max(0, num(f.unitCost)), condition: "New",
          notes: f.location.trim() ? `Stored at ${f.location.trim()}` : "", image: f.image,
          quantity: totalUnits, codes: assetCodes,
        });
        message = r.message ?? "";
        return r;
      },
      { module: "Assets", action: "Register asset (from Add Product)", detail: `${totalUnits} × ${name}` }
    );
    if (ok) {
      notify(`${message} They are in the Asset Register, not the product list.`);
      reset();
    }
  }

  function deleteNow() {
    if (!deleting) return;
    const { product, reason } = deleting;
    const ok = run((d) => deleteProduct(d, product.id, user.name, reason), { module: "Products", action: "Delete product", detail: `${product.code} ${product.name} · ${reason.trim()}` });
    if (ok) {
      setDeleting(null);
      void (async () => { try { await ctx.flush?.(); await ctx.reload?.(); } catch { /* next reload catches up */ } })();
    }
  }
  function toggle(p: Product) {
    if (p.status === "Active" && !window.confirm(`Deactivate ${p.name}? It will no longer be available for new distributions; existing stock and history stay unchanged.`)) return;
    run((d) => toggleProductStatus(d, p.id), {
      module: "Products", action: "Change status", detail: p.code,
    });
  }

  const filtered = db.products.filter(
    (p) => !p.removedAt && (status === "All" || p.status === status) && (cat === "All" || p.category === cat) && `${p.code} ${p.name} ${p.category} ${p.location}`.toLowerCase().includes(q.toLowerCase())
  );

  return (
    <>
      <Section
        title="Product Catalogue"
        subtitle="Consumable products: codes, categories, packs, stock alerts and cost. Reusable items live in the Asset Register."
        eyebrow="Master data"
        action={
          <>
            <ExportMenu title="Products" file="products" rows={[["Code", "Name", "Category", "Type", "Audience", "Stock", "Packaging", "Minimum alert", "Mid alert", "Unit cost", "Value", "Status"], ...filtered.map((p) => [p.code, p.name, p.category, p.itemType, p.intendedFor, stock[p.id] ?? 0, packText(p, stock[p.id] ?? 0), p.minStock, p.midStock ?? 0, p.unitCost, (stock[p.id] ?? 0) * p.unitCost, p.status])]} />
            <button className={btnPrimary} disabled={!allowed} onClick={openNew}>
              <Plus size={16} /> Add Product
            </button>
          </>
        }
      />
      {!allowed && <Notice tone="amber">Your role cannot manage products. You can view the catalogue.</Notice>}
      {deleting && (() => {
        const blocker = productDeleteBlocker(db, deleting.product);
        return (
          <Card title={`Delete ${deleting.product.name}?`} dialog onClose={() => setDeleting(null)} action={<button onClick={() => setDeleting(null)} aria-label="Close"><X size={18} /></button>}>
            {blocker ? (
              <div className="space-y-3">
                <p className="text-sm text-slate-700">{blocker}</p>
                <div className="flex gap-2">
                  {deleting.product.status === "Active" && <button className={btnPrimary} onClick={() => { toggle(deleting.product); setDeleting(null); }}><Power size={15} /> Deactivate instead</button>}
                  <button className={btnGhost} onClick={() => setDeleting(null)}>Close</button>
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-sm text-slate-700">Only for a product created by mistake. It disappears from the product list (with its opening stock); who deleted it and why is kept on record.</p>
                <Field label="Reason *"><input autoFocus className={inputCls} value={deleting.reason} onChange={(e) => setDeleting({ ...deleting, reason: e.target.value })} placeholder="e.g. created twice by mistake" /></Field>
                <div className="flex gap-2">
                  <button className={btnDanger} disabled={!deleting.reason.trim()} onClick={deleteNow}><Trash2 size={15} /> Delete product</button>
                  <button className={btnGhost} onClick={() => setDeleting(null)}>Cancel</button>
                </div>
              </div>
            )}
          </Card>
        );
      })()}

      {detail && (() => {
        const p = db.products.find((x) => x.id === detail);
        if (!p) return null;
        const s = stock[p.id] ?? 0;
        const vendor = db.vendors.find((v) => v.id === p.vendorId)?.name ?? "—";
        return (
          <div ref={detailRef} data-modal-layer="details" className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/35 p-4" role="dialog" aria-modal="true" aria-label={`${p.name} details`} onClick={() => setDetail(null)}>
            <div className="max-h-[90vh] w-full max-w-3xl overflow-auto rounded-2xl border border-slate-200 bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
                <div><p className="text-lg font-bold text-slate-900">Product Details</p><p className="text-xs text-slate-500">{p.code}</p></div>
                <button className={btnGhost} onClick={() => setDetail(null)} aria-label="Close"><X size={16} /></button>
              </div>
              <div className="grid gap-5 p-5 md:grid-cols-[220px_1fr]">
                <div>
                  <Img src={p.image} alt={p.name} className="h-44 w-full max-w-[220px]" preview />
                  <p className="mt-2 text-xs text-slate-500">{p.image ? "Click image to open full preview." : "No image uploaded."}</p>
                </div>
                <div className="grid gap-3 text-sm sm:grid-cols-2">
                  <div><p className="text-xs text-slate-500">Name</p><p className="font-semibold text-slate-900">{p.name}</p></div>
                  <div><p className="text-xs text-slate-500">Status</p><Badge>{p.status}</Badge></div>
                  <div><p className="text-xs text-slate-500">Category</p><p className="font-medium">{p.category}</p></div>
                  <div><p className="text-xs text-slate-500">Type / Audience</p><p className="font-medium">{p.itemType} / {p.intendedFor}</p></div>
                  <div><p className="text-xs text-slate-500">Current stock</p><p className="font-semibold">{packText(p, s)}</p></div>
                  <div><p className="text-xs text-slate-500">Min stock</p><p className="font-medium">{p.minStock} {p.baseUnit}</p></div>
                  <div><p className="text-xs text-slate-500">Unit cost / Value</p><p className="font-medium">{money(p.unitCost)} / {money(s * p.unitCost)}</p></div>
                  <div><p className="text-xs text-slate-500">Vendor</p><p className="font-medium">{vendor}</p></div>
                  <div><p className="text-xs text-slate-500">Location</p><p className="font-medium">{p.location || "—"}</p></div>
                  <div><p className="text-xs text-slate-500">Packaging</p><p className="font-medium">{p.packSize > 0 ? `${p.packSize} ${p.baseUnit} / ${p.packUnit}` : p.baseUnit}</p></div>
                </div>
              </div>
              <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 px-5 py-4">
                <button className={btnGhost} onClick={() => { setDetail(null); setHist(p.id); }}>History</button>
                <button className={btnGhost} disabled={!allowed} onClick={() => { setDetail(null); edit(p); }}>Edit</button>
                <button className={btnPrimary} onClick={() => setDetail(null)}>Close</button>
              </div>
            </div>
          </div>
        );
      })()}

      {show && (
        <Card title={editing ? "Edit Product" : reusable ? "Register Reusable Assets" : "Create Product"} dialog onClose={reset} action={<button onClick={reset} aria-label="Close"><X size={18} /></button>}>
          <form onSubmit={save} noValidate className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Item Type">
              <select aria-label="Item Type" className={inputCls} disabled={Boolean(editing)} {...bind(f, setF, "itemType")}><option>Consumable</option><option>Reusable Asset</option></select>
              {hint(editing ? "The item type cannot change after creation." : reusable ? "Each unit is registered in the Asset Register with its own asset code." : "Used up or given away (pens, paper, gifts). Kept in the product list.")}
            </Field>
            {!reusable && (
              <Field label="Product Code *">
                <input aria-label="Product Code *" className={`${inputCls} ${errors.code ? "rc-input-invalid" : ""}`} aria-invalid={Boolean(errors.code)} value={f.code} onChange={(e) => { setF({ ...f, code: e.target.value.toUpperCase() }); setErrors((x) => ({ ...x, code: undefined })); }} placeholder={f.name.trim() ? `e.g. ${nextProductCode(db, f.name)}` : "e.g. STA-001"} />
                {errorText("code")}
              </Field>
            )}
            <Field label={reusable ? "Asset Name *" : "Product Name *"}>
              <input aria-label="Product Name *" className={`${inputCls} ${errors.name ? "rc-input-invalid" : ""}`} aria-invalid={Boolean(errors.name)} value={f.name} onChange={(e) => { setF({ ...f, name: e.target.value }); setErrors((x) => ({ ...x, name: undefined })); }} />
              {errorText("name")}
            </Field>
            <Field label="Category">
              <input aria-label="Category" list="pids-categories" className={inputCls} {...bind(f, setF, "category")} placeholder="Choose or type a new one" />
              <datalist id="pids-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
              {hint("Pick an existing category or type a new one.")}
            </Field>
            {!reusable && <Field label="Intended For"><select className={inputCls} {...bind(f, setF, "intendedFor")}><option>General</option><option>Employee</option><option>Client</option><option>Guest</option><option>Event</option></select></Field>}
            {reusable && (
              <Field label="Office *">
                <select aria-label="Office *" className={inputCls} {...bind(f, setF, "companyId")}><option value="">Select office</option>{offices.map((c) => <option key={c.id} value={c.id}>{officeOptionLabel(db.companies, c)}</option>)}</select>
                {offices.length === 0 && hint("Add an office in Organization first.")}
              </Field>
            )}
            <Field label="Base Unit">
              <select aria-label="Base Unit" className={inputCls} disabled={unitLocked} value={customUnit !== null ? "__new" : f.baseUnit} onChange={(e) => {
                if (e.target.value === "__new") { setCustomUnit(""); setF({ ...f, baseUnit: "" }); }
                else { setCustomUnit(null); setF({ ...f, baseUnit: e.target.value }); }
              }}>
                {units.map((u) => <option key={u}>{u}</option>)}
                <option value="__new">+ Add new unit…</option>
              </select>
              {customUnit !== null && <input aria-label="New unit name" autoFocus maxLength={20} className={`${inputCls} mt-2`} value={customUnit} onChange={(e) => { setCustomUnit(e.target.value); setF({ ...f, baseUnit: e.target.value }); }} placeholder="e.g. Bottle, Sheet, Packet" />}
              {hint(unitLocked ? "Locked: this product already has stock movements in this unit." : "The unit every quantity is counted in.")}
            </Field>
            <Field label="Units per Pack *">
              <input aria-label="Units per Pack *" required type="number" min="1" step={measured ? "any" : "1"} className={inputCls} {...bind(f, setF, "packSize")} />
              {hint(`How many ${f.baseUnit || "units"} are in one pack (at least 1).`)}
            </Field>
            {!editing && (
              <>
                <Field label="Total Packs">
                  <input aria-label="Total Packs" type="number" min="0" step="1" className={inputCls} {...bind(f, setF, "totalPacks")} />
                  {hint("Full packs you have now. 0 if none.")}
                </Field>
                <Field label="Loose Units">
                  <input aria-label="Loose Units" type="number" min="0" step={measured ? "any" : "1"} className={inputCls} {...bind(f, setF, "looseUnits")} />
                  {hint(`Extra ${f.baseUnit || "units"} that are not a full pack. 0 if none.`)}
                </Field>
                <div className="flex items-end sm:col-span-2 lg:col-span-1">
                  <p className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-700">
                    {reusable ? "Units to register: " : "Opening stock: "}<strong className="text-slate-900">{totalUnits} {f.baseUnit}</strong>
                    <span className="block text-xs text-slate-500">{num(f.packSize) || 0} × {num(f.totalPacks) || 0} packs + {num(f.looseUnits) || 0} loose</span>
                  </p>
                </div>
                {reusable && Number.isInteger(totalUnits) && totalUnits >= 1 && totalUnits <= MAX_ASSETS_PER_REGISTRATION && (
                  <div className="sm:col-span-2 lg:col-span-3">
                    <p className="mb-2 text-xs text-slate-500">One asset code per unit. Type the first code and the next ones are suggested; you can change any of them.</p>
                    <AssetCodeBoxes inputCls={inputCls} count={totalUnits} codes={assetCodes} onChange={setAssetCodes} usedCodes={db.assets.map((a) => a.serial)} />
                  </div>
                )}
              </>
            )}
            {editing && (
              <Field label="Current Stock">
                <input aria-label="Current Stock" readOnly className={inputCls} value={`${round3(stock[editing] ?? 0)} ${f.baseUnit}`} />
                {hint("Stock is not edited here. Add stock in Receiving; correct a miscount in Stock History.")}
              </Field>
            )}
            {!reusable && (
              <>
                <Field label="Minimum Stock Alert">
                  <input aria-label="Minimum Stock Alert" type="number" min="0" step={measured ? "any" : "1"} className={inputCls} {...bind(f, setF, "minStock")} />
                  {hint(`Red alert at or below this many ${f.baseUnit || "units"}.`)}
                </Field>
                <Field label="Mid Stock Alert">
                  <input aria-label="Mid Stock Alert" type="number" min="0" step={measured ? "any" : "1"} className={inputCls} {...bind(f, setF, "midStock")} />
                  {hint(`Amber early warning at or below this many (higher than the minimum). 0 = off.`)}
                </Field>
              </>
            )}
            <Field label="Value of 1 unit (BDT)">
              <input aria-label="Value of 1 unit (BDT)" type="number" min="0" step="any" className={inputCls} {...bind(f, setF, "unitCost")} />
              {hint(`Price of one ${f.baseUnit || "unit"}. Used for stock value.`)}
            </Field>
            <Field label="Default Vendor"><select className={inputCls} {...bind(f, setF, "vendorId")}><option value="">None</option>{vendorChoices.map((v) => <option key={v.id} value={v.id}>{v.name}{v.status !== "Active" ? " (inactive)" : ""}</option>)}</select></Field>
            <Field label="Storage Location"><input className={inputCls} {...bind(f, setF, "location")} /></Field>
            {!reusable && <Field label="Status"><select className={inputCls} {...bind(f, setF, "status")}><option>Active</option><option>Inactive</option></select></Field>}
            <div className="sm:col-span-2 lg:col-span-3"><ImageUpload label={reusable ? "Asset Photo" : "Product Image"} value={f.image} onChange={(v) => setF({ ...f, image: v })} /></div>
            <div className="flex gap-2 sm:col-span-2 lg:col-span-3">
              <button className={btnPrimary} type="submit">{editing ? "Save Changes" : reusable ? `Register ${totalUnits || ""} in Asset Register` : "Create Product"}</button>
              <button className={btnGhost} type="button" onClick={reset}>Cancel</button>
            </div>
          </form>
        </Card>
      )}

      <Card
        title={`Products (${filtered.length})`}
        action={
          <div className="flex flex-wrap gap-2">
            <select aria-label="Filter by category" className={`${inputCls.replace("w-full", "w-auto")} min-w-[10rem]`} value={cat} onChange={(e) => setCat(e.target.value)}><option value="All">All categories</option>{categories.map((c) => <option key={c} value={c}>{c}</option>)}</select>
            <select aria-label="Filter by status" className={`${inputCls.replace("w-full", "w-auto")} min-w-[8.5rem]`} value={status} onChange={(e) => setStatus(e.target.value)}><option value="All">All statuses</option><option>Active</option><option>Inactive</option></select>
            <SearchBox value={q} onChange={setQ} placeholder="Search products..." />
          </div>
        }
      >
        <Table heads={["Product", "Category / Type", "Stock (packs)", "Alerts (min / mid)", "Unit cost", "Value", "Vendor", "Status", "Actions"]} min={1000} empty="No products match.">
          {filtered.flatMap((p) => {
            const s = stock[p.id] ?? 0;
            const row = (
              <tr key={p.id} className={`hover:bg-slate-50 ${ctx.focusProductId === p.id ? "bg-[#EFF6FF] ring-2 ring-inset ring-[#93C5FD]" : ""}`}>
                <td className={td}><div className="flex items-center gap-3"><Img src={p.image} alt={p.name} preview /><div><button className="text-left font-semibold text-slate-900 hover:text-[#2563EB]" onClick={() => setDetail(p.id)}>{p.name}</button><p className="text-xs text-slate-500">{p.code}</p></div></div></td>
                <td className={td}><p>{p.category}</p><p className="text-xs text-slate-500">{p.itemType} · for {p.intendedFor}</p></td>
                <td className={`${td} font-semibold ${stockLevel(p, s) === "min" ? "text-[#EF4444]" : stockLevel(p, s) === "mid" ? "text-[#D97706]" : ""}`}>
                  {packText(p, s)}
                  {stockLevel(p, s) !== "ok" && <p className="mt-1 text-[10px] font-bold uppercase tracking-wide">{stockLevel(p, s) === "min" ? "At minimum" : "Mid level"}</p>}
                </td>
                <td className={td}>{p.minStock} / {p.midStock ? p.midStock : "—"}</td>
                <td className={td}>{money(p.unitCost)}</td>
                <td className={td}>{money(s * p.unitCost)}</td>
                <td className={td}>{db.vendors.find((v) => v.id === p.vendorId)?.name ?? "—"}</td>
                <td className={td}><Badge>{p.status}</Badge></td>
                <td className={td}>
                  <div className="flex items-center gap-1.5 whitespace-nowrap">
                    <button className={`${btnGhost} rc-btn-icon`} aria-label={`View ${p.name}`} title="View" onClick={() => setDetail(p.id)}><Eye size={15} /></button>
                    <button className={`${btnGhost} rc-btn-icon`} aria-label={`${hist === p.id ? "Hide" : "Show"} stock history of ${p.name}`} aria-expanded={hist === p.id} title={hist === p.id ? "Hide history" : "Stock history"} onClick={() => setHist(hist === p.id ? null : p.id)}><History size={15} /></button>
                    <button className={`${btnGhost} rc-btn-icon`} aria-label={`Edit ${p.name}`} title="Edit" disabled={!allowed} onClick={() => edit(p)}><Pencil size={15} /></button>
                    <button className={`${btnGhost} rc-btn-icon`} aria-label={`${p.status === "Active" ? "Deactivate" : "Activate"} ${p.name}`} title={p.status === "Active" ? "Deactivate" : "Activate"} disabled={!allowed} onClick={() => toggle(p)}><Power size={15} /></button>
                    <button className={`${btnGhost} rc-btn-icon`} aria-label={`Delete ${p.name}`} title="Delete" disabled={!allowed} onClick={() => setDeleting({ product: p, reason: "" })}><Trash2 size={15} /></button>
                  </div>
                </td>
              </tr>
            );
            if (hist !== p.id) return [row];
            const entries = db.ledger.filter((e) => e.productId === p.id).sort((a, b) => b.at.localeCompare(a.at)).slice(0, 15);
            return [
              row,
              <tr key={`${p.id}-h`}>
                <td colSpan={10} className="bg-slate-50 px-4 py-4">
                  <p className="mb-2 text-sm font-semibold text-slate-800">Latest movements of {p.name}</p>
                  <Table heads={["Date", "Type", "Change", "Reference", "Party", "By"]} min={600} empty="No movements.">
                    {entries.map((e) => (
                      <tr key={e.id}><td className={td}>{e.date}</td><td className={td}>{e.type}</td><td className={`${td} font-semibold ${e.qty < 0 ? "text-[#EF4444]" : "text-[#10B981]"}`}>{e.qty > 0 ? "+" : ""}{e.qty}</td><td className={td}>{e.ref}</td><td className={td}>{e.party}</td><td className={td}>{e.by}</td></tr>
                    ))}
                  </Table>
                </td>
              </tr>,
            ];
          })}
        </Table>
      </Card>
    </>
  );
}

/* ---------- receiving ---------- */

function ReceivingTab({ ctx }: { ctx: Ctx }) {
  const { db, can, run, user, notify } = ctx;
  const allowed = can("stock.receive");
  const active = db.products.filter((p) => p.status === "Active");
  const blank = () => ({ vendorId: "", date: todayStr(), invoiceNo: "", challanNo: "", receivedBy: user.name, destination: "Main Store", notes: "" });
  const [f, setF] = useState(blank);
  // "Vendor" = a delivery; "Office" = stock that is already in the office (no vendor / challan).
  const [source, setSource] = useState<ReceiptSource>("Vendor");
  const [challan, setChallan] = useState("");
  const [lines, setLines] = useState<FormLine[]>([blankLine()]);
  const [q, setQ] = useState("");
  // Quick "+ New product" while receiving (needs product permission).
  const canAddProduct = can("product.manage");
  const blankQuick = { name: "", code: "", category: "", baseUnit: "Piece", itemType: "Consumable" };
  const [quick, setQuick] = useState<typeof blankQuick | null>(null);
  const quickDuplicate = quick ? findProductByName(db, quick.name) : undefined;
  // Cancelling a received receipt (approvers only).
  const canCancel = allowed && can("approve");
  const [cancelling, setCancelling] = useState<{ id: string; reason: string } | null>(null);

  /** Puts a product on the first empty line, or adds a new line for it. */
  function addLineFor(productId: string) {
    setLines((prev) => {
      const empty = prev.findIndex((l) => !l.productId);
      if (empty >= 0) return prev.map((l, i) => (i === empty ? { ...l, productId, mode: "unit" } : l));
      return [...prev, { ...blankLine(), productId }];
    });
  }

  function createQuickProduct() {
    if (!quick) return;
    const name = quick.name.trim();
    if (!name) { notify("Enter the product name.", "error"); return; }
    const code = quick.code.trim() || nextProductCode(db, name);
    let newId = "";
    const ok = run(
      (d) => {
        const r = createProduct(d, user, {
          code, name, category: quick.category.trim() || "General", itemType: quick.itemType as ItemType, intendedFor: "General",
          baseUnit: quick.baseUnit, packUnit: "Carton", packSize: 0, unitWeightKg: 0, minStock: 0, unitCost: 0,
          vendorId: source === "Vendor" ? f.vendorId : "", location: "Main Store", status: "Active", image: "", openingStock: 0,
        });
        newId = r.error ? "" : r.db.products[r.db.products.length - 1]?.id ?? "";
        return r;
      },
      { module: "Products", action: "Create product (while receiving)", detail: `${code} ${name}` }
    );
    if (ok && newId) { addLineFor(newId); setQuick(null); }
  }

  function cancelReceiptNow() {
    if (!cancelling) return;
    const r = db.receipts.find((x) => x.id === cancelling.id);
    const ok = run((d) => cancelReceipt(d, cancelling.id, user.name, cancelling.reason), { module: "Receiving", action: "Cancel receipt", detail: `${r?.no ?? ""} · ${cancelling.reason.trim()}` });
    if (ok) setCancelling(null);
  }

  // Check physical availability of linked challan copies via the uploads route
  // HEAD probe (404 = file is no longer on server). Only ids of displayed rows.
  const rows = useMemo(
    () => db.receipts.filter((r) => `${r.no} ${r.challanNo} ${r.invoiceNo} ${db.vendors.find((v) => v.id === r.vendorId)?.name ?? ""}`.toLowerCase().includes(q.toLowerCase())),
    [db.receipts, db.vendors, q]
  );
  const [missing, setMissing] = useState<Set<string>>(new Set());
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const ids = [...new Set(rows.map((r) => r.challanImage).filter(Boolean) as string[])];
      const missingIds = new Set<string>();
      await Promise.all(ids.map(async (id) => {
        try {
          const res = await fetch(`/api/uploads/${encodeURIComponent(id)}`, { method: "HEAD" });
          if (res.status !== 200) missingIds.add(id);
        } catch { /* network error: leave as available; 404 check happens on click */ }
      }));
      if (!cancelled) {
        setMissing((prev) => prev.size === missingIds.size && [...prev].every((id) => missingIds.has(id)) ? prev : missingIds);
      }
    })();
    return () => { cancelled = true; };
  }, [rows]);

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const ok = run(
      (d) => createReceipt(d, user, { ...f, source, challanImage: source === "Vendor" ? challan : "", lines: lines.map((l) => ({ productId: l.productId, qty: toBase(l, db.products), unitPrice: Math.max(0, num(l.price)) })) }),
      { module: "Receiving", action: source === "Office" ? "Add existing office stock" : "Create receipt", detail: source === "Office" ? "Already in the office" : f.challanNo ? `Challan ${f.challanNo}` : "No challan" }
    );
    if (ok) {
      setF(blank());
      setChallan("");
      setLines([blankLine()]);
    }
  }

  const total = (r: Receipt) => r.lines.reduce((s, l) => s + l.qty * l.unitPrice, 0);
  const offices = ["Main Store", ...db.companies.map((c) => `${c.name} (${c.officeCategory})`)];
  return (
    <>
      <ProcessRail steps={["Vendor delivery or stock already in the office", "Add products and quantities", "Save: stock is updated"]} label="Receiving workflow" />
      <div className="grid gap-6 xl:grid-cols-[460px_1fr]">
      <Card title="Receive Stock" subtitle="Add stock from a vendor delivery, or stock that is already in the office.">
        <fieldset disabled={!allowed} className="m-0 min-w-0 border-0 p-0">
          <form onSubmit={submit} className="space-y-4">
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Where the stock comes from">
              {([["Vendor", "From a vendor"], ["Office", "Already in the office"]] as const).map(([value, label]) => (
                <button key={value} type="button" role="radio" aria-checked={source === value} onClick={() => setSource(value)} className={`${source === value ? btnPrimary : btnGhost} w-full`}>{label}</button>
              ))}
            </div>
            {source === "Office" && <p className="text-xs text-slate-500">For products you already have in the office: no vendor or challan needed. The quantity is added to stock and recorded in stock history.</p>}
            {source === "Vendor" && (
              <>
                <Field label="Vendor *">
                  <select required className={inputCls} {...bind(f, setF, "vendorId")}><option value="">Select vendor</option>{db.vendors.filter((v) => v.status === "Active").map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select>
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Challan No."><input className={inputCls} {...bind(f, setF, "challanNo")} placeholder="Optional" /></Field>
                  <Field label="Invoice No."><input className={inputCls} {...bind(f, setF, "invoiceNo")} placeholder="Optional" /></Field>
                </div>
              </>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Date"><input type="date" required className={inputCls} {...bind(f, setF, "date")} /></Field>
              <Field label="Received By *"><input required className={inputCls} {...bind(f, setF, "receivedBy")} /></Field>
            </div>
            <Field label="Destination Office / Store">
              <select className={inputCls} {...bind(f, setF, "destination")}>{offices.map((o) => <option key={o}>{o}</option>)}</select>
            </Field>
            {source === "Vendor" && <ImageUpload label="Challan Copy (image or PDF)" value={challan} onChange={setChallan} allowPdf helperText="Optional: photo or PDF of the vendor challan" />}
            <div>
              <p className="mb-2 text-sm font-medium text-slate-700">Products *</p>
              <LineEditor lines={lines} setLines={setLines} products={active} showPrice />
              {canAddProduct && !quick && (
                <button type="button" className={`${btnGhost} mt-2`} onClick={() => setQuick(blankQuick)}><Plus size={15} /> New product (not in the list yet)</button>
              )}
              {!canAddProduct && <p className="mt-2 text-xs text-slate-500">Product not in the list? Ask someone with product permission to add it in Products.</p>}
              {quick && (
                <div className="mt-3 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
                  <p className="text-sm font-semibold text-slate-800">New product</p>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field label="Product Name *"><input autoFocus className={inputCls} value={quick.name} onChange={(e) => setQuick({ ...quick, name: e.target.value })} /></Field>
                    <Field label="Code"><input className={inputCls} value={quick.code} onChange={(e) => setQuick({ ...quick, code: e.target.value.toUpperCase() })} placeholder={quick.name.trim() ? `Auto: ${nextProductCode(db, quick.name)}` : "Automatic"} /></Field>
                    <Field label="Category"><input list="pids-categories-quick" className={inputCls} value={quick.category} onChange={(e) => setQuick({ ...quick, category: e.target.value })} placeholder="e.g. Stationery" /></Field>
                    <Field label="Base Unit"><select className={inputCls} value={quick.baseUnit} onChange={(e) => setQuick({ ...quick, baseUnit: e.target.value })}>{UNITS.map((u) => <option key={u}>{u}</option>)}</select></Field>
                    <Field label="Item Type"><select className={inputCls} value={quick.itemType} onChange={(e) => setQuick({ ...quick, itemType: e.target.value })}><option>Consumable</option><option>Reusable Asset</option></select></Field>
                    <datalist id="pids-categories-quick">{Array.from(new Set([...DEFAULT_CATEGORIES, ...db.products.map((p) => p.category)])).map((c) => <option key={c} value={c} />)}</datalist>
                  </div>
                  {quickDuplicate ? (
                    <div className="rounded-lg border border-[#FDE68A] bg-[#FFFBEB] p-3 text-xs text-[#B45309]">
                      <p><strong>{quickDuplicate.name}</strong> already exists (code {quickDuplicate.code}). Use it instead of creating a duplicate?</p>
                      <div className="mt-2 flex gap-2">
                        <button type="button" className={btnPrimary} onClick={() => { addLineFor(quickDuplicate.id); setQuick(null); }}>Use existing product</button>
                        <button type="button" className={btnGhost} onClick={createQuickProduct}>Create a new one anyway</button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex gap-2">
                      <button type="button" className={btnPrimary} onClick={createQuickProduct}><Plus size={15} /> Create and add to receipt</button>
                      <button type="button" className={btnGhost} onClick={() => setQuick(null)}>Cancel</button>
                    </div>
                  )}
                  <p className="text-xs text-slate-500">You can fill in packaging, minimum stock and other details later in Products.</p>
                </div>
              )}
            </div>
            <Field label="Notes"><textarea rows={2} className={inputCls} {...bind(f, setF, "notes")} /></Field>
            <button type="submit" className={`${btnPrimary} w-full`}><ArrowDownToLine size={16} /> {source === "Office" ? "Add to stock" : "Save Receipt"}</button>
          </form>
        </fieldset>
        {!allowed && <p className="mt-3 text-xs text-[#1D4ED8]">Your role cannot receive stock.</p>}
      </Card>

      <Card title="Receiving History" action={<SearchBox value={q} onChange={setQ} placeholder="Search receipt, challan, vendor..." />}>
        <Table heads={["Receipt", "Source", "Challan / Invoice", "Items", "Value", "Status", "Challan", ""]} min={1050} empty="No receipts yet.">
          {rows.flatMap((r) => {
            const row = (
              <tr key={r.id} className="hover:bg-slate-50">
                <td className={td}><p className="font-semibold">{r.no}</p><p className="text-xs text-slate-500">{r.date} · {r.destination}</p></td>
                <td className={td}>{r.source === "Office" ? <span className="text-slate-600">Already in office</span> : db.vendors.find((v) => v.id === r.vendorId)?.name ?? "—"}</td>
                <td className={td}>{r.challanNo || "—"}<p className="text-xs text-slate-500">{r.invoiceNo || "—"}</p></td>
                <td className={td}>{r.lines.map((l) => `${l.qty} × ${pname(db, l.productId)}`).join(", ")}</td>
                <td className={td}>{money(total(r))}</td>
                <td className={td}><Badge>{r.status}</Badge>{r.status === "Cancelled" && r.cancelReason && <p className="mt-1 text-xs text-slate-500">{r.cancelReason} · {r.cancelledBy}</p>}</td>
                <td className={td}>{r.challanImage ? (missing.has(r.challanImage)
                  ? <span className="text-xs font-medium text-slate-400">file missing</span>
                  : <button className={btnGhost} onClick={() => openAttachment(r.challanImage)}><Eye size={14} /> View</button>
                ) : "—"}</td>
                <td className={td}>{canCancel && r.status === "Received" && cancelling?.id !== r.id && (
                  <button className={btnGhost} onClick={() => setCancelling({ id: r.id, reason: "" })}><Undo2 size={14} /> Cancel</button>
                )}</td>
              </tr>
            );
            if (cancelling?.id !== r.id) return [row];
            return [row, (
              <tr key={`${r.id}-cancel`}>
                <td colSpan={8} className="bg-[#FEF2F2] px-4 py-3">
                  <p className="text-sm font-semibold text-[#B91C1C]">Cancel {r.no}?</p>
                  <p className="mt-1 text-xs text-slate-600">The received quantities are taken back out of stock. Only possible if that stock has not been given out yet.</p>
                  <div className="mt-2 flex flex-wrap items-end gap-2">
                    <input aria-label="Reason for cancelling" className={`${inputCls.replace("w-full", "w-auto")} min-w-[16rem] flex-1`} value={cancelling.reason} onChange={(e) => setCancelling({ ...cancelling, reason: e.target.value })} placeholder="Reason, e.g. wrong quantity entered" />
                    <button className={btnDanger} disabled={!cancelling.reason.trim()} onClick={cancelReceiptNow}>Cancel receipt</button>
                    <button className={btnGhost} onClick={() => setCancelling(null)}>Keep it</button>
                  </div>
                </td>
              </tr>
            )];
          })}
        </Table>
      </Card>
    </div>

    </>
  );
}

/* ---------- distribution ---------- */

function DistributionTab({ ctx }: { ctx: Ctx }) {
  const { db, stock, can, run, user } = ctx;
  const allowed = can("stock.issue");
  const available = db.products.filter((p) => p.status === "Active" && (stock[p.id] ?? 0) > 0);
  const blank = () => ({
    recipientType: "Employee", usage: "Office", employeeId: "", departmentId: "", officeId: "", responsiblePersonId: "", recipientName: "", recipientOrg: "", event: "", purpose: "",
    date: todayStr(), issuedBy: user.name, handover: "Direct", intermediary: "", notes: "", clientId: "",
  });
  const [f, setF] = useState(blank);
  // A client being typed in the form (saved to the client list on submit); null when picking from the list.
  const [newClient, setNewClient] = useState<{ name: string; organization: string; phone: string } | null>(null);
  const [lines, setLines] = useState<FormLine[]>([blankLine()]);
  const [pins, setPins] = useState<Record<string, string>>({});
  const [usageFilter, setUsageFilter] = useState("All");
  const [q, setQ] = useState("");
  const isEmp = f.recipientType === "Employee";
  const isDept = f.recipientType === "Department";
  const isOffice = f.recipientType === "Office";
  const isClient = f.recipientType === "Client";
  const activeClients = (db.clients ?? []).filter((c) => c.status === "Active").sort((a, b) => a.name.localeCompare(b.name));

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isClient && !newClient && !f.clientId) { ctx.notify("Select a client from the list, or choose “+ Add new client…”.", "error"); return; }
    const ok = run(
      (d) => {
        let base = d;
        let clientId = f.clientId;
        if (isClient && newClient) {
          const added = createClient(d, { ...newClient, email: "", address: "", notes: "" }, user);
          // An identical client already on the list is simply reused.
          if (!added.clientId) return added;
          clientId = added.clientId;
          if (!added.error) base = added.db;
        }
        return createIssue(base, user, { ...f, clientId, recipientType: f.recipientType as RecipientType, usage: f.usage as Usage, handover: f.handover as "Direct" | "Intermediary", lines: lines.map((l) => ({ productId: l.productId, qty: toBase(l, db.products) })) });
      },
      { module: "Distribution", action: "Create distribution", detail: `${f.recipientType} · ${f.usage}${isClient && newClient ? ` · new client ${newClient.name.trim()}` : ""}` }
    );
    if (ok) {
      setF(blank());
      setNewClient(null);
      setLines([blankLine()]);
    }
  }

  const rows = db.issues.filter(
    (i) => (usageFilter === "All" || i.usage === usageFilter) && `${i.no} ${recipientLabel(db, i)} ${i.event} ${i.purpose}`.toLowerCase().includes(q.toLowerCase())
  );

  return (
    <>
      <ProcessRail steps={["Choose recipient", "Add stock lines", "Issue and track acknowledgement"]} label="Distribution workflow" />
      <Card title="New Distribution" subtitle="One distribution can contain many products. Employee issues stay pending until the employee acknowledges.">
        <fieldset disabled={!allowed} className="m-0 min-w-0 border-0 p-0">
          <form onSubmit={submit} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="Recipient Type">
                <select className={inputCls} value={f.recipientType} onChange={(e) => { setF({ ...f, recipientType: e.target.value, clientId: "", departmentId: "", officeId: "" }); setNewClient(null); }}><option>Employee</option><option>Department</option><option>Office</option><option>Client</option><option>Guest</option><option>Other</option></select>
              </Field>
              {isEmp && <Field label="Use Type"><select className={inputCls} {...bind(f, setF, "usage")}><option value="Office">Office use</option><option value="Personal">Personal use</option></select></Field>}
              {(isEmp || isDept) && (
                <Field label={isDept ? "Custodian (optional)" : "Employee *"}>
                  <select className={inputCls} {...bind(f, setF, "employeeId")}>
                    <option value="">{isDept ? "No custodian" : "Select employee"}</option>
                    {db.employees.filter((x) => x.status === "Active").map((x) => <option key={x.id} value={x.id}>{x.empId} — {x.name}</option>)}
                  </select>
                </Field>
              )}
              {isOffice && (
                <>
                  <Field label="Office Name *">
                    <select className={inputCls} onChange={(e) => setF({ ...f, officeId: e.target.value, departmentId: "", responsiblePersonId: "" })}>
                      <option value="">Select office</option>
                      {db.companies.filter((c) => c.status === "Active").map((c) => <option key={c.id} value={c.id}>{c.code} — {officeOptionLabel(db.companies, c)}</option>)}
                    </select>
                  </Field>
                  <Field label="Department *">
                    <select className={inputCls} onChange={(e) => setF({ ...f, departmentId: e.target.value })}>
                      <option value="">Select department</option>
                      {db.departments.filter((d) => d.companyId === f.officeId).map((d) => <option key={d.id} value={d.id}>{db.companies.find((c) => c.id === d.companyId)?.code} — {d.name}</option>)}
                    </select>
                  </Field>
                  <Field label="Responsible Person *">
                    <select className={inputCls} onChange={(e) => setF({ ...f, responsiblePersonId: e.target.value })}>
                      <option value="">Select responsible person</option>
                      {db.employees.filter((x) => x.status === "Active" && x.companyId === f.officeId).map((x) => <option key={x.id} value={x.id}>{x.empId} — {x.name}</option>)}
                    </select>
                  </Field>
                </>
              )}
              {isDept && (
                <Field label="Department / Office *">
                  <select className={inputCls} {...bind(f, setF, "departmentId")}>
                    <option value="">Select</option>
                    {db.departments.map((d) => <option key={d.id} value={d.id}>{db.companies.find((c) => c.id === d.companyId)?.code} — {d.name}</option>)}
                  </select>
                </Field>
              )}
              {isClient && (
                <Field label="Client *">
                  <select
                    className={inputCls}
                    value={newClient ? "__new" : f.clientId}
                    onChange={(e) => {
                      if (e.target.value === "__new") { setNewClient({ name: "", organization: "", phone: "" }); setF({ ...f, clientId: "" }); }
                      else { setNewClient(null); setF({ ...f, clientId: e.target.value }); }
                    }}
                  >
                    <option value="">Select client</option>
                    {activeClients.map((c) => <option key={c.id} value={c.id}>{c.name}{c.organization ? ` — ${c.organization}` : ""}</option>)}
                    <option value="__new">+ Add new client…</option>
                  </select>
                </Field>
              )}
              {isClient && newClient && (
                <>
                  <Field label="New Client Name *"><input required autoFocus maxLength={80} className={inputCls} value={newClient.name} onChange={(e) => setNewClient({ ...newClient, name: e.target.value })} /></Field>
                  <Field label="Client Organization"><input maxLength={80} className={inputCls} value={newClient.organization} onChange={(e) => setNewClient({ ...newClient, organization: e.target.value })} /></Field>
                  <Field label="Client Phone"><input className={inputCls} value={newClient.phone} onChange={(e) => setNewClient({ ...newClient, phone: e.target.value })} /></Field>
                </>
              )}
              {!isEmp && !isDept && !isOffice && !isClient && (
                <>
                  <Field label="Recipient Name *"><input className={inputCls} {...bind(f, setF, "recipientName")} /></Field>
                  <Field label="Organization"><input className={inputCls} {...bind(f, setF, "recipientOrg")} /></Field>
                </>
              )}
              <Field label="Event / Occasion"><input className={inputCls} {...bind(f, setF, "event")} placeholder="e.g. Eid gift, welcome kit" /></Field>
              <Field label="Purpose"><input className={inputCls} {...bind(f, setF, "purpose")} /></Field>
              <Field label="Date"><input type="date" required className={inputCls} {...bind(f, setF, "date")} /></Field>
              <Field label="Issued By"><input readOnly className={inputCls} value={user.name} title="Recorded automatically from your account" /></Field>
              <Field label="Handover"><select className={inputCls} {...bind(f, setF, "handover")}><option>Direct</option><option>Intermediary</option></select></Field>
              {f.handover === "Intermediary" && <Field label="Intermediary Name *"><input className={inputCls} {...bind(f, setF, "intermediary")} /></Field>}
            </div>
            <div><p className="mb-2 text-sm font-medium text-slate-700">Products *</p><LineEditor lines={lines} setLines={setLines} products={available} stock={stock} /></div>
            <Field label="Notes"><input className={inputCls} {...bind(f, setF, "notes")} /></Field>
            <button className={btnPrimary} type="submit"><ArrowUpFromLine size={16} /> Submit Distribution</button>
          </form>
        </fieldset>
        {!allowed && <p className="mt-3 text-xs text-[#1D4ED8]">Your role cannot distribute products.</p>}
      </Card>

      <Card
        title="Distribution History"
        action={
          <div className="flex flex-wrap gap-2">
            <select aria-label="Filter distributions by use" className={`${inputCls.replace("w-full", "w-auto")} min-w-[8rem]`} value={usageFilter} onChange={(e) => setUsageFilter(e.target.value)}><option value="All">All uses</option><option>Personal</option><option>Office</option><option>Gift</option></select>
            <SearchBox value={q} onChange={setQ} />
          </div>
        }
      >
        <Table heads={["Reference", "Recipient", "Use / Purpose", "Items", "Handover", "Status", "Action"]} min={1100} empty="No distributions yet.">
          {rows.map((i) => (
            <tr key={i.id} className="hover:bg-slate-50">
              <td className={td}><p className="font-semibold">{i.no}</p><p className="text-xs text-slate-500">{i.date}</p></td>
              <td className={td}>{recipientLabel(db, i)}</td>
              <td className={td}><Badge>{i.usage}</Badge><p className="mt-1 text-xs text-slate-500">{i.event || i.purpose || "—"}</p></td>
              <td className={td}>{i.lines.map((l) => `${l.qty} × ${pname(db, l.productId)}`).join(", ")}</td>
              <td className={td}>{i.handover}{i.intermediary ? ` (${i.intermediary})` : ""}<p className="text-xs text-slate-500">by {i.issuedBy}</p></td>
              <td className={td}><Badge>{i.status}</Badge>{i.ackAt && <p className="mt-1 text-xs text-slate-500">Ack: {new Date(i.ackAt).toLocaleString()}</p>}</td>
              <td className={td}>
                <div className="space-y-2">
                  {(i.status === "Awaiting Acknowledgement" || i.status === "Completed") && (
                    <button className={btnGhost} onClick={() => printIssueSlip(db, i)}><Printer size={14} /> Print slip</button>
                  )}
                  {i.status === "Awaiting Acknowledgement" && (
                    <>
                      <p className="text-xs text-slate-500">PIN <span className="font-mono font-semibold text-slate-800">{i.pin}</span> (give it to the employee)</p>
                      <div className="flex gap-2">
                        <input aria-label="Acknowledgement PIN" className={`${inputCls} w-24`} placeholder="PIN" value={pins[i.id] ?? ""} onChange={(e) => setPins({ ...pins, [i.id]: e.target.value })} />
                        <button className={btnPrimary} onClick={() => run((d) => acknowledgeIssue(d, i.id, pins[i.id] ?? ""), { module: "Distribution", action: "Acknowledge", detail: i.no })}>Confirm</button>
                      </div>
                      <button
                        className={btnDanger}
                        disabled={!allowed}
                        onClick={() => {
                          const reason = window.prompt("Reason for reversing this distribution:");
                          const outstanding = i.lines.reduce((s, l) => s + Math.max(0, round3(l.qty - l.returnedQty - l.lostQty)), 0);
                          if (reason && window.confirm(`Reverse ${i.no}? This marks the distribution Reversed and restores ${outstanding} units of outstanding stock to inventory.`)) {
                            run((d) => reverseIssue(d, i.id, user.name, reason), { module: "Distribution", action: "Reverse", detail: `${i.no}: ${reason}` });
                          }
                        }}
                      >
                        <Undo2 size={14} /> Reverse
                      </button>
                    </>
                  )}
                </div>
              </td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}

/* ---------- returns ---------- */

function ReturnsTab({ ctx }: { ctx: Ctx }) {
  const { db, can, run, user } = ctx;
  const allowed = can("return.manage");
  const [mode, setMode] = useState<"Employee" | "Vendor">("Employee");
  const [e, setE] = useState({ employeeId: "", date: todayStr(), reason: "Returned after use", receivedBy: user.name, notes: "" });
  const [eLines, setELines] = useState<FormLine[]>([blankLine("Good")]);
  const [v, setV] = useState({ vendorId: "", receiptId: "", date: todayStr(), reason: "", receivedBy: user.name, notes: "" });
  const [vLines, setVLines] = useState<FormLine[]>([blankLine("Defective")]);
  const [credit, setCredit] = useState<Record<string, string>>({});
  const [q, setQ] = useState("");

  const held = useMemo(() => {
    const m = new Map<string, Product>();
    employeePossession(db, e.employeeId).forEach((r) => r.product && m.set(r.product.id, r.product));
    return Array.from(m.values());
  }, [db, e.employeeId]);
  const receipts = db.receipts.filter((r) => r.vendorId === v.vendorId && r.status === "Received");
  const receiptProducts = (db.receipts.find((r) => r.id === v.receiptId)?.lines ?? []).map((l) => db.products.find((p) => p.id === l.productId)).filter((p): p is Product => Boolean(p));

  function submitEmployee(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const ok = run(
      (d) => recordEmployeeReturn(d, user, { ...e, lines: eLines.map((l) => ({ productId: l.productId, qty: toBase(l, db.products), condition: l.condition })) }),
      { module: "Returns", action: "Employee return", detail: db.employees.find((x) => x.id === e.employeeId)?.empId ?? "" }
    );
    if (ok) { setE({ ...e, employeeId: "", notes: "" }); setELines([blankLine("Good")]); }
  }
  function submitVendor(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const ok = run(
      (d) => createVendorReturn(d, user, { ...v, lines: vLines.map((l) => ({ productId: l.productId, qty: toBase(l, db.products), condition: l.condition })) }),
      { module: "Returns", action: "Vendor return", detail: db.vendors.find((x) => x.id === v.vendorId)?.name ?? "" }
    );
    if (ok) { setV({ ...v, receiptId: "", reason: "", notes: "" }); setVLines([blankLine("Defective")]); }
  }

  function inspect(r: ReturnDoc, decision: "Write off" | "Restock" | "Reject") {
    const consequence = decision === "Write off"
      ? "This writes off the damaged items as a permanent loss and cannot be restocked from this return."
      : decision === "Reject"
        ? "This puts the returned quantity back on the employee's outstanding items."
        : "This puts the inspected quantity back into stock.";
    if (!window.confirm(`${decision} ${r.no}? ${consequence}`)) return;
    run((d) => inspectReturn(d, r.id, decision, user.name), { module: "Returns", action: `Inspection: ${decision}`, detail: r.no });
  }

  function creditReturn(r: ReturnDoc, amount: number) {
    if (!window.confirm(`Mark ${r.no} credited for à§³${amount}? This records a vendor credit and closes the return as Credited; it cannot be credited again.`)) return;
    run((d) => markVendorCredit(d, r.id, amount), { module: "Returns", action: "Vendor credit", detail: r.no });
  }

  const rows = db.returns.filter((r) => `${r.no} ${r.source} ${r.reason} ${db.employees.find((x) => x.id === r.employeeId)?.name ?? ""} ${db.vendors.find((x) => x.id === r.vendorId)?.name ?? ""}`.toLowerCase().includes(q.toLowerCase()));

  return (
    <>
      <ProcessRail steps={["Select return source", "Record condition", "Inspect and close"]} label="Returns workflow" />
      <Card title="Record a Return" subtitle="Employee returns update the employee's possession. Vendor returns reduce stock after approval.">
        <div className="mb-4 flex gap-2">
          {(["Employee", "Vendor"] as const).map((m) => <button key={m} onClick={() => setMode(m)} className={mode === m ? btnPrimary : btnGhost}>{m} Return</button>)}
        </div>
        <fieldset disabled={!allowed} className="m-0 min-w-0 border-0 p-0">
          {mode === "Employee" ? (
            <form onSubmit={submitEmployee} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Employee *"><select required className={inputCls} {...bind(e, setE, "employeeId")}><option value="">Select</option>{db.employees.map((x) => <option key={x.id} value={x.id}>{x.empId} — {x.name}</option>)}</select></Field>
                <Field label="Return Date"><input type="date" className={inputCls} {...bind(e, setE, "date")} /></Field>
                <Field label="Received By *"><input required className={inputCls} {...bind(e, setE, "receivedBy")} /></Field>
                <Field label="Reason"><input className={inputCls} {...bind(e, setE, "reason")} /></Field>
              </div>
              {e.employeeId && held.length === 0 && <p className="text-sm text-[#1D4ED8]">This employee currently holds no returnable items.</p>}
              <LineEditor lines={eLines} setLines={setELines} products={held} conditions={["Good", "Damaged", "Lost"]} defaultCondition="Good" />
              <button className={btnPrimary} type="submit"><RotateCcw size={15} /> Record Employee Return</button>
            </form>
          ) : (
            <form onSubmit={submitVendor} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <Field label="Vendor *"><select required className={inputCls} value={v.vendorId} onChange={(ev) => setV({ ...v, vendorId: ev.target.value, receiptId: "" })}><option value="">Select</option>{db.vendors.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>
                <Field label="Original Receipt *"><select required className={inputCls} {...bind(v, setV, "receiptId")}><option value="">Select</option>{receipts.map((r) => <option key={r.id} value={r.id}>{r.no} · {r.challanNo}</option>)}</select></Field>
                <Field label="Date"><input type="date" className={inputCls} {...bind(v, setV, "date")} /></Field>
                <Field label="Handled By *"><input required className={inputCls} {...bind(v, setV, "receivedBy")} /></Field>
                <Field label="Reason *" className="sm:col-span-2"><input required className={inputCls} {...bind(v, setV, "reason")} placeholder="e.g. Defect found after inspection" /></Field>
              </div>
              <LineEditor lines={vLines} setLines={setVLines} products={receiptProducts} conditions={["Defective", "Wrong Item", "Damaged", "Excess"]} defaultCondition="Defective" />
              <button className={btnPrimary} type="submit"><Truck size={15} /> Submit Vendor Return</button>
            </form>
          )}
        </fieldset>
        {!allowed && <p className="mt-3 text-xs text-[#1D4ED8]">Your role cannot record returns.</p>}
      </Card>

      <Card title="Return Register" action={<SearchBox value={q} onChange={setQ} />}>
        <Table heads={["Reference", "Type / Party", "Items", "Reason", "Status", "Action"]} min={1000} empty="No returns yet.">
          {rows.map((r) => (
            <tr key={r.id} className="hover:bg-slate-50">
              <td className={td}><p className="font-semibold">{r.no}</p><p className="text-xs text-slate-500">{r.date}</p></td>
              <td className={td}>{r.source}<p className="text-xs text-slate-500">{r.source === "Employee" ? db.employees.find((x) => x.id === r.employeeId)?.name : db.vendors.find((x) => x.id === r.vendorId)?.name}</p></td>
              <td className={td}>{r.lines.map((l) => `${l.qty} × ${pname(db, l.productId)} [${l.condition}]`).join(", ")}</td>
              <td className={td}>{r.reason}{r.inspection && <p className="text-xs text-slate-500">{r.inspection}</p>}</td>
              <td className={td}><Badge>{r.status}</Badge>{r.creditAmount > 0 && <p className="mt-1 text-xs text-slate-500">Credit {money(r.creditAmount)}</p>}</td>
              <td className={td}>
                {r.status === "Pending Inspection" && (
                  <div className="flex flex-wrap gap-2">
                    {(["Restock", "Write off", "Reject"] as const).map((dcs) => (
                      <button key={dcs} className={dcs === "Reject" ? btnDanger : btnGhost} disabled={!allowed} onClick={() => inspect(r, dcs)}>{dcs}</button>
                    ))}
                  </div>
                )}
                {r.status === "Returned to Vendor" && (
                  <div className="flex gap-2">
                    <input aria-label={`Credit amount for ${r.no}`} className={`${inputCls} w-28`} type="number" min="0" placeholder="Credit à§³" value={credit[r.id] ?? String(Math.round(vendorReturnValue(db, r)))} onChange={(ev) => setCredit({ ...credit, [r.id]: ev.target.value })} />
                    <button className={btnGhost} disabled={!allowed} onClick={() => creditReturn(r, num(credit[r.id] ?? String(vendorReturnValue(db, r))))}>Mark credited</button>
                  </div>
                )}
              </td>
            </tr>
          ))}
        </Table>
      </Card>
    </>
  );
}

/* ---------- vendors ---------- */

const blankVendor = { name: "", contact: "", phone: "", email: "", address: "", notes: "", status: "Active" };

function VendorsTab({ ctx }: { ctx: Ctx }) {
  const { db, can, run } = ctx;
  const allowed = can("vendor.manage");
  const [f, setF] = useState(blankVendor);
  const [editing, setEditing] = useState<string | null>(null);
  const [show, setShow] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState("");

  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const ok = run(
      (d) => editing
        ? updateVendor(d, editing, { ...f, name: f.name.trim(), status: f.status as ActiveState })
        : createVendor(d, { ...f, name: f.name.trim(), status: f.status as ActiveState }),
      { module: "Vendors", action: editing ? "Update vendor" : "Create vendor", detail: f.name }
    );
    if (ok) { setF(blankVendor); setEditing(null); setShow(false); }
  }

  function toggleVendor(vd: Vendor) {
    if (vd.status === "Active" && !window.confirm(`Deactivate ${vd.name}? It will no longer be selectable for new receipts; past purchases, returns and credits stay unchanged.`)) return;
    run((d) => toggleVendorStatus(d, vd.id), {
      module: "Vendors", action: "Change status", detail: vd.name,
    });
  }

  const list = db.vendors.filter((v) => `${v.name} ${v.contact} ${v.phone}`.toLowerCase().includes(q.toLowerCase()));

  return (
    <>
      <Section title="Vendors" subtitle="Who supplied what, at which price, and what was returned." eyebrow="Supplier directory" action={<button className={btnPrimary} disabled={!allowed} onClick={() => { setEditing(null); setF(blankVendor); setShow(true); }}><Plus size={16} /> Add Vendor</button>} />
      {show && (
        <Card title={editing ? "Edit Vendor" : "New Vendor"} dialog onClose={() => setShow(false)} action={<button onClick={() => setShow(false)} aria-label="Close"><X size={18} /></button>}>
          <form onSubmit={save} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Vendor Name *"><input required className={inputCls} {...bind(f, setF, "name")} /></Field>
            <Field label="Contact Person"><input className={inputCls} {...bind(f, setF, "contact")} /></Field>
            <Field label="Phone"><input className={inputCls} {...bind(f, setF, "phone")} /></Field>
            <Field label="Email"><input type="email" className={inputCls} {...bind(f, setF, "email")} /></Field>
            <Field label="Status"><select className={inputCls} {...bind(f, setF, "status")}><option>Active</option><option>Inactive</option></select></Field>
            <Field label="Address"><input className={inputCls} {...bind(f, setF, "address")} /></Field>
            <Field label="Notes" className="sm:col-span-2 lg:col-span-3"><input className={inputCls} {...bind(f, setF, "notes")} /></Field>
            <div className="flex gap-2 sm:col-span-2 lg:col-span-3"><button className={btnPrimary} type="submit">Save Vendor</button><button className={btnGhost} type="button" onClick={() => setShow(false)}>Cancel</button></div>
          </form>
        </Card>
      )}
      <Card action={<SearchBox value={q} onChange={setQ} placeholder="Search vendors..." />}>
        <Table heads={["Vendor", "Contact", "Receipts", "Purchased", "Status", "Actions"]} min={1100} empty="No vendors.">
          {list.flatMap((vd) => {
            const s = vendorStats(db, vd.id);
            const row = (
              <tr key={vd.id} className="hover:bg-slate-50">
                <td className={`${td} font-semibold`}>{vd.name}</td>
                <td className={td}>{vd.contact || "—"}<p className="text-xs text-slate-500">{vd.phone}</p></td>
                <td className={td}>{s.receipts}</td>
                <td className={td}>{money(s.purchased)}</td>
                <td className={td}><Badge>{vd.status}</Badge></td>
                <td className={td}>
                  <div className="flex gap-2">
                    <button className={btnGhost} onClick={() => setOpen(open === vd.id ? null : vd.id)}>{open === vd.id ? "Hide" : "Products"}</button>
                    <button className={btnGhost} disabled={!allowed} onClick={() => { setEditing(vd.id); setF({ name: vd.name, contact: vd.contact, phone: vd.phone, email: vd.email, address: vd.address, notes: vd.notes, status: vd.status }); setShow(true); }}>Edit</button>
                    <button className={btnGhost} disabled={!allowed} onClick={() => toggleVendor(vd)}>{vd.status === "Active" ? "Deactivate" : "Activate"}</button>
                  </div>
                </td>
              </tr>
            );
            if (open !== vd.id) return [row];
            return [
              row,
              <tr key={`${vd.id}-d`}>
                <td colSpan={6} className="bg-slate-50 px-4 py-4">
                  <Table heads={["Product", "Qty received", "Total value", "Latest price", "Qty returned"]} min={600} empty="No products received from this vendor yet.">
                    {Array.from(s.rows.entries()).map(([pid, x]) => (
                      <tr key={pid}><td className={td}>{pname(db, pid)}</td><td className={td}>{x.qty}</td><td className={td}>{money(x.value)}</td><td className={td}>{money(x.last)}</td><td className={td}>{x.returned}</td></tr>
                    ))}
                  </Table>
                </td>
              </tr>,
            ];
          })}
        </Table>
      </Card>
    </>
  );
}

/* ---------- clients (gift recipients) ---------- */

const blankClient: ClientForm & { status: ActiveState } = { name: "", organization: "", phone: "", email: "", address: "", notes: "", status: "Active" };

function ClientsTab({ ctx }: { ctx: Ctx }) {
  const { db, can, run, user } = ctx;
  const allowed = can("stock.issue");
  const [f, setF] = useState(blankClient);
  const [editing, setEditing] = useState<string | null>(null);
  const [show, setShow] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const clients = db.clients ?? [];

  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const ok = run(
      (d) => (editing ? updateClient(d, editing, f) : createClient(d, f, user)),
      { module: "Clients", action: editing ? "Update client" : "Create client", detail: `${f.name.trim()}${f.organization.trim() ? ` (${f.organization.trim()})` : ""}` }
    );
    if (ok) { setF(blankClient); setEditing(null); setShow(false); }
  }

  function toggle(c: Client) {
    if (c.status === "Active" && !window.confirm(`Deactivate ${c.name}? They will no longer appear when issuing gifts; their gift history stays.`)) return;
    run((d) => toggleClientStatus(d, c.id), { module: "Clients", action: "Change status", detail: c.name });
  }

  const list = clients
    .filter((c) => `${c.name} ${c.organization} ${c.phone} ${c.email}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => a.name.localeCompare(b.name));

  return (
    <>
      <Section
        title="Clients"
        subtitle="People and companies who receive gifts, and everything given to each of them."
        eyebrow="Gift recipients"
        action={
          <div className="flex gap-2">
            <ExportMenu title="Clients" file="clients" rows={[["Name", "Organization", "Phone", "Email", "Address", "Gifts", "Items", "Value", "Last gift", "Status"], ...list.map((c) => { const s = clientGifts(db, c.id); return [c.name, c.organization, c.phone, c.email, c.address, s.gifts.length, s.items, s.value, s.last, c.status]; })]} />
            <button className={btnPrimary} disabled={!allowed} onClick={() => { setEditing(null); setF(blankClient); setShow(true); }}><Plus size={16} /> Add Client</button>
          </div>
        }
      />
      {show && (
        <Card title={editing ? "Edit Client" : "New Client"} dialog onClose={() => setShow(false)} action={<button onClick={() => setShow(false)} aria-label="Close"><X size={18} /></button>}>
          <form onSubmit={save} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            <Field label="Client Name *"><input required maxLength={80} className={inputCls} {...bind(f, setF, "name")} /></Field>
            <Field label="Organization"><input maxLength={80} className={inputCls} {...bind(f, setF, "organization")} /></Field>
            <Field label="Phone"><input className={inputCls} {...bind(f, setF, "phone")} /></Field>
            <Field label="Email"><input type="email" className={inputCls} {...bind(f, setF, "email")} /></Field>
            <Field label="Address"><input className={inputCls} {...bind(f, setF, "address")} /></Field>
            {editing && <Field label="Status"><select className={inputCls} {...bind(f, setF, "status")}><option>Active</option><option>Inactive</option></select></Field>}
            <Field label="Notes" className="sm:col-span-2 lg:col-span-3"><input className={inputCls} {...bind(f, setF, "notes")} /></Field>
            <div className="flex gap-2 sm:col-span-2 lg:col-span-3"><button className={btnPrimary} type="submit">Save Client</button><button className={btnGhost} type="button" onClick={() => setShow(false)}>Cancel</button></div>
          </form>
        </Card>
      )}
      {!allowed && <Notice tone="amber">Your role can view clients but cannot add or change them.</Notice>}
      <Card action={<SearchBox value={q} onChange={setQ} placeholder="Search clients..." />}>
        <Table heads={["Client", "Contact", "Gifts", "Items given", "Value", "Last gift", "Status", "Actions"]} min={1100} empty="No clients yet. Add one here, or choose “+ Add new client…” when distributing a gift.">
          {list.flatMap((c) => {
            const s = clientGifts(db, c.id);
            const row = (
              <tr key={c.id} className="hover:bg-slate-50">
                <td className={td}><p className="font-semibold">{c.name}</p><p className="text-xs text-slate-500">{c.organization || "—"}</p></td>
                <td className={td}>{c.phone || "—"}<p className="text-xs text-slate-500">{c.email}</p></td>
                <td className={td}>{s.gifts.length}</td>
                <td className={td}>{s.items}</td>
                <td className={td}>{money(s.value)}</td>
                <td className={td}>{s.last || "—"}</td>
                <td className={td}><Badge>{c.status}</Badge></td>
                <td className={td}>
                  <div className="flex gap-2">
                    <button className={btnGhost} onClick={() => setOpen(open === c.id ? null : c.id)}>{open === c.id ? "Hide" : "Gifts"}</button>
                    <button className={btnGhost} disabled={!allowed} onClick={() => { setEditing(c.id); setF({ name: c.name, organization: c.organization, phone: c.phone, email: c.email, address: c.address, notes: c.notes, status: c.status }); setShow(true); }}>Edit</button>
                    <button className={btnGhost} disabled={!allowed} onClick={() => toggle(c)}>{c.status === "Active" ? "Deactivate" : "Activate"}</button>
                  </div>
                </td>
              </tr>
            );
            if (open !== c.id) return [row];
            return [
              row,
              <tr key={`${c.id}-g`}>
                <td colSpan={8} className="bg-slate-50 px-4 py-4">
                  <Table heads={["Date", "Reference", "Products", "Event / purpose", "Issued by", "Value"]} min={700} empty="Nothing given to this client yet.">
                    {[...s.gifts].sort((a, b) => b.date.localeCompare(a.date)).map((i) => (
                      <tr key={i.id}>
                        <td className={td}>{i.date}</td>
                        <td className={td}>{i.no}</td>
                        <td className={td}>{i.lines.map((l) => `${l.qty} × ${pname(db, l.productId)}`).join(", ")}</td>
                        <td className={td}>{[i.event, i.purpose].filter(Boolean).join(" · ") || "—"}</td>
                        <td className={td}>{i.issuedBy || i.createdBy}</td>
                        <td className={td}>{money(i.lines.reduce((v, l) => v + l.qty * l.unitCost, 0))}</td>
                      </tr>
                    ))}
                  </Table>
                </td>
              </tr>,
            ];
          })}
        </Table>
      </Card>
    </>
  );
}

/* ---------- ledger & adjustments ---------- */

function LedgerTab({ ctx }: { ctx: Ctx }) {
  const { db, stock, can, run, user } = ctx;
  const allowed = can("stock.adjust");
  const [f, setF] = useState({ productId: "", kind: "Damage", qty: "1", date: todayStr() });
  const [productFilter, setProductFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("All");

  const rows = useMemo(() => {
    const bal: Record<string, number> = {};
    const asc = [...db.ledger].sort((a, b) => a.at.localeCompare(b.at));
    const withBal = asc.map((e) => {
      bal[e.productId] = round3((bal[e.productId] ?? 0) + e.qty);
      return { e, balance: bal[e.productId] };
    });
    return withBal.reverse().filter(({ e }) => (!productFilter || e.productId === productFilter) && (typeFilter === "All" || e.type === typeFilter));
  }, [db.ledger, productFilter, typeFilter]);

  function submit(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    const ok = run((d) => createAdjustment(d, user, {
      ...f,
      kind: f.kind as AdjKind,
      qty: num(f.qty),
      reason: `${f.kind} adjustment`,
    }), { module: "Ledger", action: `${f.kind} request`, detail: pname(db, f.productId) });
    if (ok) setF({ ...f, qty: "1" });
  }

  return (
    <>
      <Card title="Damage / Loss / Adjustment" subtitle="Reduces or corrects stock. Needs approval unless you are Super Admin.">
        <fieldset disabled={!allowed} className="m-0 min-w-0 border-0 p-0">
          <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Product *"><select required className={inputCls} {...bind(f, setF, "productId")}><option value="">Select</option>{db.products.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.name} ({stock[p.id] ?? 0})</option>)}</select></Field>
            <Field label="Type"><select className={inputCls} {...bind(f, setF, "kind")}><option>Damage</option><option>Loss</option><option>Decrease</option><option>Increase</option></select></Field>
            <Field label="Quantity *"><input required type="number" min="0" step="any" className={inputCls} {...bind(f, setF, "qty")} /></Field>
            <Field label="Date"><input type="date" className={inputCls} {...bind(f, setF, "date")} /></Field>
            <div className="sm:col-span-2 lg:col-span-4"><button className={btnPrimary} type="submit"><ClipboardList size={15} /> Submit</button></div>
          </form>
        </fieldset>
        {!allowed && <p className="mt-3 text-xs text-[#1D4ED8]">Your role cannot adjust stock.</p>}
        {db.adjustments.length > 0 && (
          <div className="mt-5">
            <Table heads={["Reference", "Product", "Type", "Qty", "By", "Status"]} min={800}>
              {db.adjustments.slice(0, 6).map((a) => (
                <tr key={a.id}><td className={td}>{a.no}</td><td className={td}>{pname(db, a.productId)}</td><td className={td}>{a.kind}</td><td className={td}>{a.qty}</td><td className={td}>{a.by}</td><td className={td}><Badge>{a.status}</Badge></td></tr>
              ))}
            </Table>
          </div>
        )}
      </Card>

      <Card
        title="Stock History"
        subtitle="Current stock is always the sum of these entries."
        action={
          <div className="flex flex-wrap gap-2">
            <select aria-label="Stock history product filter" className={inputCls} value={productFilter} onChange={(e) => setProductFilter(e.target.value)}><option value="">All products</option>{db.products.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
            <select aria-label="Stock history type filter" className={inputCls} value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>{["All", "Opening", "Receive", "Receipt Cancelled", "Issue", "Employee Return", "Vendor Return", "Adjustment", "Damage", "Loss", "Reversal"].map((t) => <option key={t}>{t}</option>)}</select>
            <ExportMenu title="Stock history" file="stock-history" rows={[["Date", "Product", "Type", "Change", "Balance", "Reference", "Party", "By", "Note"], ...rows.map(({ e, balance }) => [e.date, pname(db, e.productId), e.type, e.qty, balance, e.ref, e.party, e.by, e.note])]} />
          </div>
        }
      >
        <Table heads={["Date", "Product", "Type", "Change", "Balance", "Reference", "Party", "By", "Note"]} min={1100} empty="No ledger entries.">
          {rows.slice(0, 300).map(({ e, balance }) => (
            <tr key={e.id} className="hover:bg-slate-50">
              <td className={td}>{e.date}</td>
              <td className={`${td} font-medium`}>{pname(db, e.productId)}</td>
              <td className={td}>{e.type}</td>
              <td className={`${td} font-semibold ${e.qty < 0 ? "text-[#EF4444]" : "text-[#10B981]"}`}>{e.qty > 0 ? "+" : ""}{e.qty}</td>
              <td className={td}>{balance}</td>
              <td className={td}>{e.ref}</td>
              <td className={td}>{e.party}</td>
              <td className={td}>{e.by}</td>
              <td className={`${td} max-w-[220px]`}>{e.note || "—"}</td>
            </tr>
          ))}
        </Table>
        {rows.length > 300 && <p className="mt-3 text-xs text-slate-500">Showing the latest 300 of {rows.length} entries. Use CSV for all of them.</p>}
      </Card>
    </>
  );
}

/* ---------- stock take (physical count) ---------- */

function StockTakeTab({ ctx }: { ctx: Ctx }) {
  const { db, stock, can, run, user } = ctx;
  const allowed = can("stock.adjust");
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [q, setQ] = useState("");
  const active = db.products.filter((p) => p.status === "Active" && `${p.code} ${p.name}`.toLowerCase().includes(q.toLowerCase()));
  const entered = Object.entries(counts).filter(([, v]) => v !== "").map(([productId, v]) => ({ productId, counted: num(v) }));
  const diffCount = entered.filter((c) => Math.abs(c.counted - (stock[c.productId] ?? 0)) > EPS).length;

  return (
    <>
      <ProcessRail steps={["Count shelf stock", "Review differences", "Submit for approval"]} label="Stock take workflow" />
      <Card
      title="Physical Stock Take"
      subtitle="Count the real quantity on the shelf. Differences become adjustment requests (approval rules apply)."
      action={
        <div className="flex flex-wrap gap-2">
          <SearchBox value={q} onChange={setQ} />
          <button
            className={btnPrimary}
            disabled={!allowed || diffCount === 0}
            onClick={() => { if (run((d) => createStockTake(d, user, entered), { module: "Stock Take", action: "Submit counts", detail: `${diffCount} difference(s)` })) setCounts({}); }}
          >
            <ClipboardCheck size={15} /> Submit {diffCount || ""} difference{diffCount === 1 ? "" : "s"}
          </button>
        </div>
      }
    >
      {!allowed && <p className="mb-3 text-xs text-[#1D4ED8]">Your role cannot submit a stock take.</p>}
      <Table heads={["Product", "System stock", "Counted", "Difference"]} min={650} empty="No products.">
        {active.map((p) => {
          const sys = stock[p.id] ?? 0;
          const raw = counts[p.id] ?? "";
          const diff = raw === "" ? null : round3(num(raw) - sys);
          return (
            <tr key={p.id} className="hover:bg-slate-50">
              <td className={td}><div className="flex items-center gap-3"><Img src={p.image} alt={p.name} className="h-10 w-10" /><div><p className="font-semibold">{p.name}</p><p className="text-xs text-slate-500">{p.code}</p></div></div></td>
              <td className={`${td} font-medium`}>{sys} {p.baseUnit}</td>
              <td className={td}><input aria-label={`Counted stock for ${p.name}`} type="number" min="0" step="any" disabled={!allowed} className={`${inputCls} w-32`} value={raw} onChange={(e) => setCounts({ ...counts, [p.id]: e.target.value })} placeholder="Count" /></td>
              <td className={`${td} font-semibold ${diff === null || diff === 0 ? "text-slate-400" : diff < 0 ? "text-[#EF4444]" : "text-[#10B981]"}`}>{diff === null ? "—" : diff > 0 ? `+${diff}` : diff}</td>
            </tr>
          );
        })}
      </Table>
      </Card>
    </>
  );
}

/* ---------- reports ---------- */

function ReportsTab({ ctx }: { ctx: Ctx }) {
  const { db, stock, can } = ctx;
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [productFilter, setProductFilter] = useState("");
  const [employeeFilter, setEmployeeFilter] = useState("");
  const [vendorFilter, setVendorFilter] = useState("");

  const month = todayStr().slice(0, 7);
  const defaultFrom = `${month}-01`;
  const defaultTo = todayStr();
  const activeFrom = from || defaultFrom;
  const activeTo = to || defaultTo;

  const rows = useMemo(
    () =>
      movementInRange(db, activeFrom, activeTo).filter((r) => {
        if (productFilter && r.p.id !== productFilter) return false;
        return true;
      }),
    [db, activeFrom, activeTo, productFilter]
  );

  const tot = rows.reduce((t, r) => ({ rv: t.rv + r.receivedValue, iv: t.iv + r.issuedValue, lv: t.lv + r.lossValue }), { rv: 0, iv: 0, lv: 0 });
  const qtyTot = rows.reduce((t, r) => ({ received: t.received + r.received, issued: t.issued + r.issued }), { received: 0, issued: 0 });
  const canSeeCost = can("product.manage");
  const low = lowStock(db, stock);
  const dead = deadStock(db, stock);
  const dmgRows = damageSummary(db, { from: activeFrom, to: activeTo }).filter((x) =>
    productFilter ? x.product.id === productFilter : true
  );
  const monthIssues = issuesInRange(db, activeFrom, activeTo).filter(
    (i) =>
      (i.status === "Awaiting Acknowledgement" || i.status === "Completed") &&
      (!productFilter || i.lines.some((l) => l.productId === productFilter))
  );
  const byUse = (["Personal", "Office", "Gift"] as Usage[]).map((u) => {
    const list = monthIssues.filter((i) => i.usage === u);
    // When a product is selected, count only that product's lines so the
    // distribution breakdown agrees with the movement table and CSV.
    const lines = list.flatMap((i) =>
      productFilter ? i.lines.filter((l) => l.productId === productFilter) : i.lines
    );
    return {
      u, count: list.length,
      qty: lines.reduce((s, l) => s + l.qty, 0),
      value: lines.reduce((s, l) => s + l.qty * l.unitCost, 0),
    };
  });
  const top = [...rows].filter((r) => r.issued > 0).sort((a, b) => b.issuedValue - a.issuedValue).slice(0, 5);

  const empMovements = db.employees
    .filter((e) => employeeFilter ? e.id === employeeFilter : true)
    .map((e) => employeeMovement(db, e.id, { from: activeFrom, to: activeTo }));

  const vendorMovements = db.vendors
    .filter((v) => vendorFilter ? v.id === vendorFilter : true)
    .map((v) => vendorMovement(db, v.id, { from: activeFrom, to: activeTo }));

  return (
    <>
      <Section
        title="Reports"
        subtitle="Movement for the selected date range, usage breakdown, low stock, dead stock, damage and loss."
        eyebrow="Analysis studio"
        action={
          <>
            <div className="flex flex-wrap gap-2 items-end">
              <label className="flex flex-col gap-1 text-xs font-medium text-slate-500">
                From
                <input type="date" aria-label="Report from date" className={inputCls} value={activeFrom} onChange={(e) => setFrom(e.target.value)} />
              </label>
              <label className="flex flex-col gap-1 text-xs font-medium text-slate-500">
                To
                <input type="date" aria-label="Report to date" className={inputCls} value={activeTo} onChange={(e) => setTo(e.target.value)} />
              </label>
              <button className={btnGhost} onClick={() => { setFrom(""); setTo(""); }}>Reset dates</button>
              <select aria-label="Report product" className={inputCls} value={productFilter} onChange={(e) => setProductFilter(e.target.value)}>
                <option value="">All products</option>
                {db.products.map((p) => <option key={p.id} value={p.id}>{p.code} — {p.name}</option>)}
              </select>
              <select aria-label="Report employee" className={inputCls} value={employeeFilter} onChange={(e) => setEmployeeFilter(e.target.value)}>
                <option value="">All employees</option>
                {db.employees.map((e) => <option key={e.id} value={e.id}>{e.empId} — {e.name}</option>)}
              </select>
              <select aria-label="Report vendor" className={inputCls} value={vendorFilter} onChange={(e) => setVendorFilter(e.target.value)}>
                <option value="">All vendors</option>
                {db.vendors.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
              {can("report.view") && (
                <ExportMenu title={`Stock movement ${activeFrom} to ${activeTo}`} file={`movement-${activeFrom}-to-${activeTo}`} rows={[["Product", "Opening", "Received", "Issued", "Employee return", "Vendor return", "Adjustment", "Damage/Loss", "Closing", "Purchased value", "Issued value", "Loss value"], ...rows.map((r) => [r.p.name, r.opening, r.received, r.issued, r.empReturn, r.vendorReturn, r.adjustment, r.damage, r.closing, r.receivedValue, r.issuedValue, r.lossValue])]} />
              )}
            </div>
          </>
        }
      />
      {!can("report.view") ? (
        <Notice tone="amber">Your role cannot view reports.</Notice>
      ) : (
      <>
      <div className="grid gap-4 sm:grid-cols-3">
        <Stat title={`Purchased (${activeFrom} to ${activeTo})`} value={canSeeCost ? tot.rv : qtyTot.received} format={canSeeCost ? money : undefined} tone="blue" icon={<ArrowDownToLine size={18} />} detail={canSeeCost ? undefined : "Units received"} />
        <Stat title={`Issued (${activeFrom} to ${activeTo})`} value={canSeeCost ? tot.iv : qtyTot.issued} format={canSeeCost ? money : undefined} tone="violet" icon={<ArrowUpFromLine size={18} />} detail={canSeeCost ? undefined : "Units issued"} />
        {canSeeCost && <Stat title="Damage / loss (cost)" value={tot.lv} format={money} tone="rose" icon={<AlertTriangle size={18} />} />}
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card title="Distribution by Use Type" subtitle="Personal vs office vs gift/external">
          <Table heads={["Use", "Distributions", "Quantity", ...(canSeeCost ? ["Cost value"] : [])]} min={450}>
            {byUse.map((x) => (<tr key={x.u}><td className={td}><Badge>{x.u}</Badge></td><td className={td}>{x.count}</td><td className={td}>{x.qty}</td>{canSeeCost && <td className={td}>{money(x.value)}</td>}</tr>))}
          </Table>
        </Card>
        <Card title="Top Issued Products" subtitle="By cost value this month">
          <Table heads={["Product", "Issued qty", ...(canSeeCost ? ["Cost value"] : [])]} min={450} empty="Nothing issued in this range.">
            {top.map((r) => (<tr key={r.p.id}><td className={td}>{r.p.name}</td><td className={td}>{r.issued}</td>{canSeeCost && <td className={td}>{money(r.issuedValue)}</td>}</tr>))}
          </Table>
        </Card>
      </div>

      <Card title={`Stock Movement — ${activeFrom} to ${activeTo}`}>
        <Table heads={["Product", "Opening", "Received", "Issued", "Emp. return", "Vendor return", "Adj.", "Dmg/Loss", "Closing", ...(canSeeCost ? ["Issued value", "Loss value"] : [])]} min={1200}>
          {rows.map((r) => (
            <tr key={r.p.id} className="hover:bg-slate-50">
              <td className={`${td} font-medium`}>{r.p.name}</td><td className={td}>{r.opening}</td><td className={td}>{r.received}</td><td className={td}>{r.issued}</td>
              <td className={td}>{r.empReturn}</td><td className={td}>{r.vendorReturn}</td><td className={td}>{r.adjustment}</td><td className={td}>{r.damage}</td>
              <td className={`${td} font-semibold`}>{r.closing}</td>{canSeeCost && <><td className={td}>{money(r.issuedValue)}</td><td className={td}>{money(r.lossValue)}</td></>}
            </tr>
          ))}
        </Table>
      </Card>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card title="Low Stock & Reorder Suggestion">
          <Table heads={["Product", "Stock", "Minimum", "Suggested order"]} min={500} empty="Nothing is below the minimum level.">
            {low.map((p) => (<tr key={p.id}><td className={td}>{p.name}</td><td className={td}>{packText(p, stock[p.id] ?? 0)}</td><td className={td}>{p.minStock}</td><td className={td}>{Math.max(0, round3(p.minStock * 2 - (stock[p.id] ?? 0)))} {p.baseUnit}</td></tr>))}
          </Table>
        </Card>
        <Card title={`Dead / Slow Stock (${db.settings.deadStockDays}+ days without issue)`}>
          <Table heads={["Product", "Stock", "Days idle", ...(canSeeCost ? ["Value locked"] : [])]} min={500} empty="No dead stock.">
            {dead.map((x) => (<tr key={x.product.id}><td className={td}>{x.product.name}</td><td className={td}>{stock[x.product.id] ?? 0}</td><td className={td}>{x.days}</td>{canSeeCost && <td className={td}>{money((stock[x.product.id] ?? 0) * x.product.unitCost)}</td>}</tr>))}
          </Table>
        </Card>
      </div>

      <Card title={`Employee Movements — ${activeFrom} to ${activeTo}`}>
        <Table heads={["Employee", "Issued Qty", ...(canSeeCost ? ["Issued Value"] : []), "Returned Qty", ...(canSeeCost ? ["Returned Value"] : []), "Lost Qty", ...(canSeeCost ? ["Lost Value"] : []), "Outstanding"]} min={1100} empty="No employees.">
          {empMovements.map((m) => (
            <tr key={m.employee.id} className="hover:bg-slate-50">
              <td className={td}>{m.employee.name}</td>
              <td className={td}>{m.issuedQty}</td>
              {canSeeCost && <td className={td}>{money(m.issuedValue)}</td>}
              <td className={td}>{m.returnedQty}</td>
              {canSeeCost && <td className={td}>{money(m.returnedValue)}</td>}
              <td className={td}>{m.lostQty}</td>
              {canSeeCost && <td className={td}>{money(m.lostValue)}</td>}
              <td className={td}>{m.outstandingQty}</td>
            </tr>
          ))}
        </Table>
      </Card>

      <Card title={`Vendor Movements — ${activeFrom} to ${activeTo}`}>
        <Table heads={["Vendor", "Receipts", ...(canSeeCost ? ["Purchased"] : []), "Returned Qty", ...(canSeeCost ? ["Returned Value", "Net Payable"] : [])]} min={1000} empty="No vendors.">
          {vendorMovements.map((m) => (
            <tr key={m.vendor.id} className="hover:bg-slate-50">
              <td className={td}>{m.vendor.name}</td>
              <td className={td}>{m.receipts}</td>
              {canSeeCost && <td className={td}>{money(m.purchased)}</td>}
              <td className={td}>{m.returnedQty}</td>
              {canSeeCost && <><td className={td}>{money(m.returnedValue)}</td><td className={td}>{money(m.netPayable)}</td></>}
            </tr>
          ))}
        </Table>
      </Card>

      <Card title={`Damage & Loss Register — ${activeFrom} to ${activeTo}`}>
        <Table heads={["Date", "Product", "Type", "Qty", "Source", "Employee", "Reference", "Reason", "Value"]} min={1000} empty="No damage or loss in this range.">
          {dmgRows.map((x) => (
            <tr key={x.reference + x.date}><td className={td}>{x.date}</td><td className={td}>{x.product.name}</td><td className={td}><Badge>{x.kind}</Badge></td><td className={td}>{x.qty}</td><td className={td}>{x.source}</td><td className={td}>{x.employee}</td><td className={td}>{x.reference}</td><td className={td}>{x.reason}</td><td className={td}>{money(x.value)}</td></tr>
          ))}
        </Table>
      </Card>
      </>
      )}
    </>
  );
}

/* =========================================================
   APP HOOK (server-synced state, permissions)
   ========================================================= */

export function useApp(userId: string, initial: { state: Db; version: number }) {
  const [db, setDb] = useState<Db>(initial.state);
  const [toast, setToast] = useState<{ msg: string; tone: "ok" | "error" } | null>(null);
  const [syncStatus, setSyncStatus] = useState<"saved" | "saving" | "error">("saved");
  const dbRef = useRef(db);
  const versionRef = useRef(initial.version);
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef(0);
  const failed = useRef(false);
  const skip = useRef(false);
  const timer = useRef<number | undefined>(undefined);

  const notify = useCallback((msg: string, tone: "ok" | "error" = "ok") => {
    setToast({ msg, tone });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setToast(null), 5000);
  }, []);

  const applyServer = useCallback((state: unknown, version: number) => {
    const n = normalizeDb(state);
    if (!n) return;
    dbRef.current = n;
    versionRef.current = version;
    setDb(n);
  }, []);

  /** Saves the current data to the server. Saves run one after another. */
  const push = useCallback(() => {
    const snapshot = dbRef.current;
    if (pending.current === 0) failed.current = false;
    pending.current += 1;
    setSyncStatus("saving");
    queue.current = queue.current
      .then(async () => {
        if (skip.current) return;
        try {
          const res = await fetch("/api/db", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ state: snapshot, version: versionRef.current }),
          });
          const data = await res.json().catch(() => ({}));
          if (res.ok) {
            versionRef.current = data.version;
            if (pending.current <= 1) setSyncStatus(failed.current ? "error" : "saved");
            return;
          }
          if (res.status === 401) {
            window.location.reload();
            return;
          }
          if (res.status === 409 && data.state) {
            skip.current = true;
            failed.current = true;
            applyServer(data.state, data.version);
            setSyncStatus("error");
            notify("Someone else saved first. The latest data was loaded. Please repeat your last action.", "error");
            return;
          }
          failed.current = true;
          setSyncStatus("error");
          notify(data.error ?? "Could not save to the server.", "error");
        } catch {
          failed.current = true;
          setSyncStatus("error");
          notify("Server not reachable. Your last change was not saved.", "error");
        }
      })
      .finally(() => {
        pending.current -= 1;
        if (pending.current === 0) skip.current = false;
      });
  }, [applyServer, notify]);

  /** Re-reads authoritative state (used after server-owned monitoring actions). */
  const reload = useCallback(async () => {
    try {
      const res = await fetch("/api/db", { cache: "no-store" });
      if (res.status === 401) {
        window.location.reload();
        return false;
      }
      if (!res.ok) return false;
      const data = await res.json();
      if (typeof data.version === "number" && data.state) applyServer(data.state, data.version);
      return true;
    } catch {
      notify("Could not refresh stock monitoring.", "error");
      return false;
    }
  }, [applyServer, notify]);

  /**
   * Explicit, audited server action for stock monitoring. Wait for queued
   * inventory saves first so the server transform sees the latest ledger.
   */
  const monitor = useCallback(
    async (action: "confirm-initial" | "correct-baseline" | "acknowledge" | "resolve", payload: Record<string, unknown>, successMessage?: string) => {
      try {
        await queue.current;
        const res = await fetch("/api/stock-monitoring", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action, ...payload }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          notify(data.error ?? "Stock monitoring action failed.", "error");
          return false;
        }
        await reload();
        if (successMessage) notify(successMessage);
        return true;
      } catch {
        notify("Stock monitoring server is not reachable.", "error");
        return false;
      }
    },
    [notify, reload],
  );

  // Pick up changes made by other users every few seconds.
  useEffect(() => {
    const id = window.setInterval(async () => {
      if (pending.current > 0 || document.hidden) return;
      try {
        const res = await fetch("/api/db", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (pending.current === 0 && data.version > versionRef.current) applyServer(data.state, data.version);
      } catch {
        /* ignore network errors while polling */
      }
    }, 8000);
    return () => window.clearInterval(id);
  }, [applyServer]);

  const found = db.users.find((u) => u.id === userId && u.active);
  const user: AppUser = found ?? db.users[0];
  const stock = useMemo(() => stockMap(db.ledger), [db.ledger]);

  const can = useCallback(
    (p: Perm) => {
      if (user.role === "Super Admin") return true;
      if (p === "backup") return user.backupAccess;
      return (db.perms[user.role] ?? []).includes(p);
    },
    [user, db.perms]
  );

  const run = useCallback(
    (fn: (d: Db) => Result, audit?: { module: string; action: string; detail: string }) => {
      const cur = dbRef.current;
      const actor = cur.users.find((u) => u.id === userId && u.active);
      if (!actor) {
        notify("Your account is not active.", "error");
        return false;
      }
      const r = fn(cur);
      if (r.error) {
        notify(r.error, "error");
        return false;
      }
      let next = r.db;
      if (audit) {
        next = { ...next, audit: [...next.audit, { id: makeId("a"), at: nowIso(), userId: actor.id, userName: actor.name, role: actor.role, ...audit }] };
      }
      dbRef.current = next;
      setDb(next);
      push();
      if (r.message) notify(r.message);
      return true;
    },
    [notify, push, userId]
  );

  const flush = useCallback(() => queue.current, []);
  const ctx: Ctx = useMemo(
    () => ({ db, user, stock, can, run, notify, flush, reload, monitor, syncStatus }),
    [db, user, stock, can, run, notify, flush, reload, monitor, syncStatus],
  );
  return { ctx, toast, dismissToast: () => setToast(null), valid: Boolean(found) };
}
