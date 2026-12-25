"use client";

import { cloneElement, isValidElement, useEffect, useId, useMemo, useRef, useState } from "react";
import type { ChangeEvent, FormEvent, ReactElement, ReactNode } from "react";
import {
  AlertTriangle, Bell, Boxes, Building2, CheckCircle2, ChevronRight, ClipboardCheck, Clock, Database,
  Download, History, LayoutDashboard, Menu, Monitor, Moon, Package, Plus, Search, ShieldCheck, Sun, Upload, Users, X,
} from "lucide-react";
import ExportMenu from "./components/ExportMenu";
import AuthGate from "./components/AuthGate";
import type { Initial, Session } from "./components/AuthGate";
import { ModuleHero } from "./components/AppVisuals";
import CompanyManagement from "./components/CompanyManagement";
import InventoryManagement, {
  Badge, Card, Empty, Field, Img, Notice, PERMS, RANK, ROLES, Stat, Table, btnDanger, btnGhost, btnPrimary,
  decideApproval, deadStock, fadeIn, fail, inputCls, lowStock, money, normalizeDb,
  td, todayStr, useApp,
} from "./components/InventoryManagement";
import type { AppUser, Ctx, Perm, Role } from "./components/InventoryManagement";
import { stockAlerts as computeStockAlerts, type StockAlert } from "../lib/inventory-ops";

/* The app needs a signed-in user, so everything renders inside AuthGate. */
export default function Page() {
  return <AuthGate>{(session, initial, logout) => <Home session={session} initial={initial} logout={logout} />}</AuthGate>;
}

type PageName = "Dashboard" | "Companies" | "Employees" | "Assets" | "Inventory" | "Approvals" | "Users" | "Audit" | "Backup";

type NavItem = { name: PageName; label: string; icon: typeof Package; show: boolean; badge?: number };

const USERNAME_RE = /^[A-Za-z0-9._-]{3,32}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Account identities can be null when the caller is not authorized to see them. */
type ManagedUser = AppUser & { username?: string | null; email?: string | null };
const identityCell = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : "—");

/* Dashboard activity feed helpers. */
const initials = (name: string) => name.replace(/^Md\.?\s+/i, "").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join("").toUpperCase() || "?";
const avatarTone = (name: string) => [...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 5;
function timeAgo(iso: string, now: number) {
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return "";
  const mins = Math.floor(Math.max(0, now - t) / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "yesterday";
  return days < 7 ? `${days}d ago` : new Date(t).toLocaleDateString();
}

/** Moves focus into a dialog, traps Tab, closes on Escape and restores focus. */
function useTrappedDialog(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const node = ref.current;
    const focusable = () =>
      Array.from(node?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []).filter((el) => !el.hasAttribute("disabled"));
    (focusable()[0] ?? node)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        closeRef.current();
        return;
      }
      if (e.key !== "Tab" || !node) return;
      const items = focusable();
      if (!items.length) {
        e.preventDefault();
        node.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || !node.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !node.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, []);
  return ref;
}

function LabeledField({ label, htmlFor, error, hint, children }: { label: string; htmlFor: string; error?: string; hint?: string; children: ReactNode }) {
  const control =
    isValidElement(children) && !(children.props as { "aria-label"?: string })["aria-label"]
      ? cloneElement(children as ReactElement<Record<string, unknown>>, {
          id: htmlFor,
          "aria-invalid": Boolean(error),
          "aria-describedby": error ? `${htmlFor}-error` : hint ? `${htmlFor}-hint` : undefined,
        })
      : children;
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-1.5 block text-sm font-medium text-slate-700">{label}</label>
      {control}
      {error ? <p id={`${htmlFor}-error`} role="alert" className="mt-1 text-xs font-medium text-[#DC2626]">{error}</p> : hint ? <p id={`${htmlFor}-hint`} className="mt-1 text-xs text-slate-500">{hint}</p> : null}
    </div>
  );
}

function Home({ session, initial, logout }: { session: Session; initial: Initial; logout: () => void }) {
  const app = useApp(session.id, initial);
  const { ctx } = app;
  const { db, user, can } = ctx;
  const [focusProductId, setFocusProductId] = useState<string | null>(null);
  const [focusSeq, setFocusSeq] = useState(0);
  const [inventoryTab, setInventoryTab] = useState<string | null>(null);
  const shellCtx: Ctx = { ...ctx, goApprovals: () => go("Approvals"), focusProductId, inventoryTab };
  const [page, setPage] = useState<PageName>("Dashboard");
  const [sidebar, setSidebar] = useState(false);
  const [bell, setBell] = useState(false);
  const [palette, setPalette] = useState(false);

  useEffect(() => {
    if (!app.valid) logout();
  }, [app.valid, logout]);

  const pending = db.approvals.filter((a) => a.status === "Pending").length;
  // Stock alerts come from each product's Minimum and Mid stock levels.
  const stockAlerts = computeStockAlerts(db, ctx.stock);
  const lowCount = stockAlerts.filter((a) => a.level === "min").length;
  const bellCount = pending + stockAlerts.length;

  function openProduct(productId: string) {
    setFocusProductId(productId);
    setFocusSeq((n) => n + 1);
    setBell(false);
    go("Inventory");
  }

  const nav: { group: string; items: NavItem[] }[] = [
    { group: "OVERVIEW", items: [{ name: "Dashboard", label: "Dashboard", icon: LayoutDashboard, show: true }] },
    {
      group: "ORGANIZATION",
      items: [
        { name: "Companies", label: "Organization", icon: Building2, show: true },
        { name: "Employees", label: "Employees", icon: Users, show: true },
        { name: "Assets", label: "Asset Register", icon: Monitor, show: true },
      ],
    },
    { group: "INVENTORY", items: [{ name: "Inventory", label: "Inventory", icon: Package, show: true, badge: stockAlerts.length }] },
    {
      group: "CONTROL",
      items: [
        { name: "Approvals", label: "Approvals", icon: ClipboardCheck, show: true, badge: pending },
      ],
    },
    {
      group: "ADMINISTRATION",
      items: [
        { name: "Users", label: "Users & Access", icon: ShieldCheck, show: can("user.manage") },
        { name: "Audit", label: "Audit Log", icon: History, show: can("audit.view") },
        { name: "Backup", label: "Backup & Settings", icon: Database, show: can("backup") || user.role === "Super Admin" },
      ],
    },
  ];

  const allItems = nav.flatMap((g) => g.items);
  const allowedPage = allItems.find((i) => i.name === page)?.show ?? false;
  const current: PageName = allowedPage ? page : "Dashboard";
  const currentLabel = allItems.find((i) => i.name === current)?.label ?? current;
  const currentGroup = nav.find((g) => g.items.some((i) => i.name === current))?.group ?? "OVERVIEW";

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPalette((v) => !v);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  /** Opens a page; for Inventory an optional tab can be named (e.g. "receiving"). */
  function go(p: PageName, tab?: string) {
    setPage(p);
    // A product focus request belongs to the Inventory visit that opened it.
    if (p !== "Inventory") setFocusProductId(null);
    if (p === "Inventory") {
      setInventoryTab(tab ?? null);
      setFocusSeq((n) => n + 1);
    }
    setSidebar(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function render() {
    switch (current) {
      case "Dashboard": return <Dashboard ctx={ctx} go={go} />;
      case "Companies": return <CompanyManagement ctx={ctx} view="companies" />;
      case "Employees": return <CompanyManagement ctx={ctx} view="employees" />;
      case "Assets": return <CompanyManagement ctx={ctx} view="assets" />;
      // Remount on each focus request so the product tab can derive its initial
      // filter directly from ctx instead of synchronising state in an effect.
      case "Inventory": return <InventoryManagement key={`${focusProductId ?? "inventory"}:${inventoryTab ?? ""}:${focusSeq}`} ctx={shellCtx} />;
      case "Approvals": return <Approvals ctx={ctx} />;
      case "Users": return <UsersPage ctx={ctx} />;
      case "Audit": return <AuditPage ctx={ctx} />;
      default: return <BackupPage ctx={ctx} />;
    }
  }

  return (
    <div className="rc-app min-h-screen text-slate-800">
      {sidebar && <button aria-label="Close sidebar" onClick={() => setSidebar(false)} className="fixed inset-0 z-[74] bg-[#1F2937]/20 backdrop-blur-sm lg:hidden" />}

      <aside className={`rc-sidebar fixed inset-y-0 left-0 z-[75] flex w-72 flex-col transition-transform duration-300 lg:translate-x-0 ${sidebar ? "translate-x-0" : "-translate-x-full"}`}>
        <div className="flex h-20 items-center justify-between px-6">
          <div className="flex items-center gap-3">
            <div className="rc-brand-mark flex h-10 w-10 items-center justify-center rounded-xl"><Boxes size={23} /></div>
            <div><p className="text-base font-extrabold tracking-tight text-white">REAL CAPITA</p><p className="text-[10px] font-semibold tracking-[0.18em] text-slate-500">GROUP</p></div>
          </div>
          <button onClick={() => setSidebar(false)} className="rounded-lg p-2 hover:bg-white/10 lg:hidden" aria-label="Close sidebar"><X size={19} /></button>
        </div>

        <div className="rc-sidebar-user border-b p-4">
          <p className="text-[10px] font-bold tracking-wider text-slate-400">SIGNED IN AS</p>
          <p className="mt-1 text-sm font-semibold text-white">{user.name}</p>
          <p className="text-xs text-slate-300">{user.role}</p>
          <button onClick={logout} className={`${btnGhost} mt-3 w-full`}>Sign out</button>
        </div>

        <nav className="flex-1 space-y-6 overflow-y-auto px-3 py-5">
          {nav.map((g) => {
            const items = g.items.filter((i) => i.show);
            if (!items.length) return null;
            return (
              <div key={g.group}>
                <p className="mb-2 px-3 text-[10px] font-bold tracking-[0.15em] text-slate-400">{g.group}</p>
                <div className="space-y-1">
                  {items.map((i) => {
                    const Icon = i.icon;
                    const active = current === i.name;
                    return (
                      <button key={i.name} onClick={() => go(i.name)} data-group={g.group.toLowerCase()} className={`group flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm font-medium transition-all ${active ? "rc-nav-active" : "text-[#374151] hover:text-[#2563EB] hover:bg-[#EFF6FF]"}`}>
                        <span className="rc-nav-icon"><Icon size={18} /></span>
                        <span className="flex-1">{i.label}</span>
                        {!!i.badge && <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${active ? "bg-white/20 text-white" : "bg-[#F3F4F6] text-[#4B5563]"}`}>{i.badge}</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </nav>

        <div className="rc-sidebar-footer border-t p-4 text-[11px] leading-5 text-slate-300">
          <div className={`mb-1 flex items-center gap-2 font-semibold ${ctx.syncStatus === "error" ? "text-[#EF4444]" : ctx.syncStatus === "saving" ? "text-[#F59E0B]" : "text-[#10B981]"}`}>
            {ctx.syncStatus === "error" ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} />}
            {ctx.syncStatus === "error" ? "Save failed - review the message and retry" : ctx.syncStatus === "saving" ? "Saving changes..." : "All changes saved"}
          </div>
          Data is saved in the server database and shared by all users.
        </div>
      </aside>

      <div className="min-h-screen lg:pl-72">
        <header className="rc-header sticky top-0 z-[75] flex h-20 items-center justify-between gap-4 px-4 sm:px-6 xl:px-8">
          <div className="flex items-center gap-3">
            <button onClick={() => setSidebar(true)} className="rc-icon-btn rounded-lg p-2 lg:hidden" aria-label="Open menu"><Menu size={21} /></button>
            <div className="rc-breadcrumb hidden text-sm text-slate-400 sm:block">
              PIDS <ChevronRight className="mx-1 inline" size={14} />
              <span className="hidden text-[11px] font-bold tracking-[0.14em] text-slate-400 lg:inline">{currentGroup}</span>
              <ChevronRight className="mx-1 hidden text-slate-300 lg:inline" size={14} />
              <span className="font-semibold text-slate-700">{currentLabel}</span>
            </div>
          </div>

          <button onClick={() => setPalette(true)} className="rc-search hidden min-w-0 max-w-md flex-1 items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-sm transition md:flex">
            <Search size={16} className="shrink-0" /> <span className="min-w-0 flex-1 truncate">Search products, employees, challans...</span>
            <kbd className="rounded-md border px-1.5 py-0.5 text-[10px] font-semibold">Ctrl K</kbd>
          </button>

          <div className="flex items-center gap-3">
            <span role="status" className={`hidden rounded-lg px-2 py-1 text-xs font-semibold lg:inline ${ctx.syncStatus === "error" ? "bg-[#FEF2F2] text-[#DC2626]" : ctx.syncStatus === "saving" ? "bg-[#FFFBEB] text-[#B45309]" : "bg-[#ECFDF5] text-[#047857]"}`}>
              {ctx.syncStatus === "error" ? "Save failed" : ctx.syncStatus === "saving" ? "Saving..." : "Saved"}
            </span>
            <StockAlertRail alerts={stockAlerts} onOpen={() => setBell(true)} />
            <button onClick={() => setPalette(true)} className="rc-icon-btn rounded-xl p-2.5 md:hidden" aria-label="Search"><Search size={19} /></button>
            <ThemeToggle />
            <div className="relative">
              <button aria-label="Notifications" aria-expanded={bell} onClick={() => setBell(!bell)} className="rc-icon-btn relative rounded-xl p-2.5 transition">
                <Bell size={19} />{bellCount > 0 && <span className="rc-bell-dot absolute right-2 top-2 h-2.5 w-2.5 rounded-full bg-[#EF4444]" />}
              </button>
              {bell && (
                <NotificationsPanel
                  ctx={ctx}
                  pending={pending}
                  lowCount={lowCount}
                  alerts={stockAlerts}
                  onClose={() => setBell(false)}
                  onOpenApprovals={() => { setBell(false); go("Approvals"); }}
                  onOpenProduct={openProduct}
                />
              )}
            </div>
            <div className="flex items-center gap-2 border-l pl-3">
              <div className="rc-avatar flex h-9 w-9 items-center justify-center rounded-full text-xs font-bold text-white">{user.name.slice(0, 2).toUpperCase()}</div>
              <div className="hidden sm:block"><p className="text-xs font-semibold text-slate-800">{user.name}</p><p className="text-[10px] text-slate-500">{user.role}</p></div>
            </div>
          </div>
        </header>

        <main className="mx-auto max-w-[1600px] p-4 sm:p-6 xl:p-8">
          <div key={current} className={fadeIn}>{render()}</div>
          <footer className="rc-footer mt-10 flex flex-col justify-between gap-2 py-5 text-xs sm:flex-row">
            <span>© 2026 Real Capita · Product Inventory & Distribution System</span>
            <span>Server-side authorization and data validation are enforced.</span>
          </footer>
        </main>
      </div>

      {palette && <Palette ctx={ctx} items={allItems.filter((i) => i.show)} go={(p) => { setPalette(false); go(p); }} onClose={() => setPalette(false)} />}

      {app.toast && (
        <div role="status" className={`rc-toast fixed bottom-5 right-5 z-[65] flex max-w-sm items-start gap-3 rounded-xl border px-4 py-3 text-sm shadow-lg ${app.toast.tone === "ok" ? "border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]" : "border-[#FECACA] bg-[#FEF2F2] text-[#DC2626]"}`}>
          {app.toast.tone === "ok" ? <CheckCircle2 size={18} className="mt-0.5 shrink-0" /> : <AlertTriangle size={18} className="mt-0.5 shrink-0" />}
          <span>{app.toast.msg}</span>
          <button onClick={app.dismissToast} aria-label="Dismiss"><X size={16} /></button>
        </div>
      )}

      <StockAlertPopup alerts={stockAlerts} onOpenProduct={openProduct} />
    </div>
  );
}

/* Light/dark switch. The saved choice is applied before paint by app/layout.tsx. */
function ThemeToggle() {
  const [dark, setDark] = useState(() => typeof document !== "undefined" && document.documentElement.dataset.theme === "dark");
  function toggle() {
    const next = !dark;
    setDark(next);
    if (next) document.documentElement.dataset.theme = "dark";
    else delete document.documentElement.dataset.theme;
    try { localStorage.setItem("rc-theme", next ? "dark" : "light"); } catch { /* storage blocked: theme lasts this visit only */ }
  }
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={dark ? "Switch to light mode" : "Switch to dark mode"}
      title={dark ? "Light mode" : "Dark mode"}
      className="rc-icon-btn rc-theme-toggle rounded-xl p-2.5 transition"
    >
      {dark ? <Sun size={19} /> : <Moon size={19} />}
    </button>
  );
}

/* =========================================================
   NOTIFICATIONS PANEL
========================================================= */

function NotificationsPanel({
  ctx, pending, lowCount, alerts, onClose, onOpenApprovals, onOpenProduct,
}: {
  ctx: Ctx;
  pending: number;
  lowCount: number;
  alerts: StockAlert[];
  onClose: () => void;
  onOpenApprovals: () => void;
  onOpenProduct: (productId: string) => void;
}) {
  const ref = useTrappedDialog(onClose);
  void ctx;
  return (
    <div
      ref={ref}
      role="dialog"
      aria-label="Notifications"
      className={`rc-popover rc-pop absolute right-0 top-12 z-[75] flex max-h-[78vh] w-[min(92vw,30rem)] flex-col rounded-xl border border-slate-200 bg-white p-4 shadow-xl`}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="font-bold text-slate-900">Notifications</p>
          <p className="text-xs text-slate-500">{alerts.length} stock alert{alerts.length === 1 ? "" : "s"} · {lowCount} at minimum</p>
        </div>
        <button onClick={onClose} aria-label="Close notifications" className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"><X size={17} /></button>
      </div>

      <div className="mt-3 space-y-2 overflow-y-auto pr-1">
        {alerts.length === 0 && <p className="rounded-lg bg-slate-50 p-3 text-sm text-slate-500">No stock alerts. Products appear here when stock falls to their Mid or Minimum alert level.</p>}
        {alerts.map((a) => (
          <div key={a.product.id} className="rounded-xl border border-slate-200 bg-white p-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${a.level === "min" ? "bg-[#FEE2E2] text-[#DC2626]" : "bg-[#FEF3C7] text-[#B45309]"}`}>{a.level === "min" ? "At minimum" : "Mid level"}</span>
            </div>
            <p className="mt-2 text-sm font-semibold text-slate-900">{a.product.name}</p>
            <p className="text-xs text-slate-500">{a.product.code} · {a.qty} {a.product.baseUnit} left · minimum {a.product.minStock}{a.product.midStock ? ` · mid ${a.product.midStock}` : ""}</p>
            <button className="mt-2 text-xs font-semibold text-[#1D4ED8]" onClick={() => onOpenProduct(a.product.id)}>Open product</button>
          </div>
        ))}
      </div>

      <div className="mt-3 space-y-1 border-t border-slate-200 pt-3 text-sm text-slate-600">
        <p>{pending} request(s) waiting for approval. <button onClick={onOpenApprovals} className="font-semibold text-[#1D4ED8]">Open approvals</button></p>
      </div>
    </div>
  );
}

/* =========================================================
   GLOBAL SEARCH (Ctrl + K)
========================================================= */

type Hit = { label: string; sub: string; page: PageName; icon: typeof Package };

function Palette({ ctx, items, go, onClose }: { ctx: Ctx; items: NavItem[]; go: (p: PageName) => void; onClose: () => void }) {
  const { db } = ctx;
  const [q, setQ] = useState("");
  const ref = useTrappedDialog(onClose);

  function select(hit: Hit) {
    onClose();
    go(hit.page);
  }

  const hits = useMemo<Hit[]>(() => {
    const t = q.trim().toLowerCase();
    const pages: Hit[] = items.map((i) => ({ label: i.label, sub: "Go to page", page: i.name, icon: i.icon }));
    if (!t) return pages;
    const m = (s: string) => s.toLowerCase().includes(t);
    const out: Hit[] = pages.filter((p) => m(p.label));
    db.products.filter((p) => m(`${p.code} ${p.name} ${p.category}`)).slice(0, 5).forEach((p) => out.push({ label: p.name, sub: `Product · ${p.code} · ${ctx.stock[p.id] ?? 0} ${p.baseUnit}`, page: "Inventory", icon: Package }));
    db.employees.filter((e) => m(`${e.empId} ${e.name} ${e.designation}`)).slice(0, 5).forEach((e) => out.push({ label: e.name, sub: `Employee · ${e.empId}`, page: "Employees", icon: Users }));
    db.vendors.filter((v) => m(`${v.name} ${v.contact}`)).slice(0, 4).forEach((v) => out.push({ label: v.name, sub: "Vendor", page: "Inventory", icon: Package }));
    db.receipts.filter((r) => m(`${r.no} ${r.challanNo} ${r.invoiceNo}`)).slice(0, 4).forEach((r) => out.push({ label: `${r.no} · challan ${r.challanNo}`, sub: `Receipt · ${r.status}`, page: "Inventory", icon: Package }));
    db.issues.filter((i) => m(`${i.no} ${i.recipientName} ${i.event}`)).slice(0, 4).forEach((i) => out.push({ label: i.no, sub: `Distribution · ${i.status}`, page: "Inventory", icon: Package }));
    db.assets.filter((a) => m(`${a.tag} ${a.name} ${a.serial}`)).slice(0, 4).forEach((a) => out.push({ label: `${a.name} (${a.serial || a.tag})`, sub: `Asset · ${a.tag} · ${a.status}`, page: "Assets", icon: Monitor }));
    db.companies.filter((c) => m(`${c.name} ${c.code}`)).slice(0, 3).forEach((c) => out.push({ label: c.name, sub: `Office · ${c.code}`, page: "Companies", icon: Building2 }));
    return out.slice(0, 14);
  }, [q, items, db, ctx.stock]);

  return (
    <div className="rc-overlay fixed inset-0 z-[75] flex items-start justify-center bg-[#1F2937]/20 p-4 pt-[12vh] backdrop-blur-sm" onClick={onClose}>
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-label="Global search"
        className={`rc-dialog rc-popover rc-pop w-full max-w-xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-slate-100 px-4">
          <Search size={18} className="text-slate-400" aria-hidden="true" />
          <input
            aria-label="Search products, employees and records"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && hits[0]) { e.preventDefault(); select(hits[0]); } }}
            placeholder="Search products, employees, vendors, challan, assets..."
            className="h-14 flex-1 bg-transparent text-sm outline-none placeholder:text-slate-400"
          />
          <kbd className="rounded-md border border-slate-200 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500">Esc</kbd>
        </div>
        <div className="max-h-[50vh] overflow-y-auto p-2">
          {hits.length === 0 && <p className="p-6 text-center text-sm text-slate-500">Nothing found for &ldquo;{q}&rdquo;.</p>}
          {hits.map((h, i) => {
            const Icon = h.icon;
            return (
              <button key={i} onClick={() => select(h)} className="rc-hit flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-[#EFF6FF]">
                <span className="rounded-lg bg-slate-100 p-2 text-slate-600"><Icon size={16} /></span>
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold text-slate-800">{h.label}</span><span className="block truncate text-xs text-slate-500">{h.sub}</span></span>
                <ChevronRight size={15} className="text-slate-300" />
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

/* =========================================================
   DASHBOARD
========================================================= */

function Dashboard({ ctx, go }: { ctx: Ctx; go: (p: PageName, tab?: string) => void }) {
  const { db, stock, user, can } = ctx;
  const low = lowStock(db, stock);
  const dead = deadStock(db, stock);
  const pending = db.approvals.filter((a) => a.status === "Pending");
  const canSeeCost = can("product.manage");
  const value = canSeeCost ? db.products.reduce((s, p) => s + (stock[p.id] ?? 0) * (p.unitCost ?? 0), 0) : 0;
  const last = db.settings.lastBackupAt;
  const [now] = useState(() => Date.now());
  const backupAge = useMemo(() => {
    if (!last) return null;
    const t = new Date(last).getTime();
    return Number.isFinite(t) ? Math.floor((now - t) / 86400000) : null;
  }, [last, now]);
  const backupDue = backupAge === null || backupAge >= db.settings.backupReminderDays;
  const month = todayStr().slice(0, 7);
  const hour = new Date().getHours();
  const greet = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  // Pending operational counts
  const stockAlerts = computeStockAlerts(db, stock);
  const atMinimum = stockAlerts.filter((a) => a.level === "min");

  // Damaged value this month
  const damagedValueThisMonth = db.damages
    .filter((x) => x.date.slice(0, 7) === month)
    .reduce((s, x) => s + x.value, 0);

  // Real monthly flow used by the dashboard visualisation.
  const receivedThisMonth = db.receipts
    .filter((r) => r.status === "Received" && String(r.date).slice(0, 7) === month)
    .reduce((s, r) => s + r.lines.reduce((n, l) => n + Number(l.qty || 0), 0), 0);
  const issuedThisMonth = db.issues
    .filter((i) => (i.status === "Completed" || i.status === "Awaiting Acknowledgement") && String(i.date).slice(0, 7) === month)
    .reduce((s, i) => s + i.lines.reduce((n, l) => n + Number(l.qty || 0), 0), 0);
  const flowMax = Math.max(receivedThisMonth, issuedThisMonth, 1);
  const receivedPct = Math.round((receivedThisMonth / flowMax) * 100);
  const issuedPct = Math.round((issuedThisMonth / flowMax) * 100);

  // Top 5 products by quantity that actually left the store in the last 90 days.
  const since = new Date(now - 90 * 86400000).toISOString().slice(0, 10);
  const issuedQty = new Map<string, number>();
  for (const i of db.issues) {
    if ((i.status !== "Completed" && i.status !== "Awaiting Acknowledgement") || String(i.date) < since) continue;
    for (const l of i.lines) issuedQty.set(l.productId, (issuedQty.get(l.productId) ?? 0) + Number(l.qty || 0));
  }
  const topIssued = [...issuedQty]
    .map(([id, qty]) => ({ product: db.products.find((p) => p.id === id), id, qty }))
    .filter((x) => x.qty > 0)
    .sort((a, b) => b.qty - a.qty)
    .slice(0, 5);
  const topMax = topIssued[0]?.qty ?? 1;
  const recent = [...db.audit].reverse().slice(0, 8);

  return (
    <div className="rc-dashboard space-y-6" data-rc-module="dashboard">
      <ModuleHero
        eyebrow="Operations overview"
        title={`${greet}, ${user.name.split(" ")[0]}`}
        description="A live view of stock movement, approvals, assets and the actions waiting for your team."
        artVariant="dashboard"
        tags={[
          `${db.products.filter((p) => p.status === "Active").length} active products`,
          `${low.length} low stock`,
          `${pending.length} approvals waiting`,
        ]}
        actions={
          <>
            <button className={btnPrimary} onClick={() => go("Inventory")}><Plus size={16} /> Open Inventory</button>
            <button className={btnGhost} onClick={() => go("Assets")}><Monitor size={16} /> Asset Register</button>
          </>
        }
      />

      {backupDue && (ctx.can("backup") || user.role === "Super Admin") && (
        <Notice tone="amber">Backup reminder: {backupAge === null ? "no backup has been downloaded yet." : `last backup was ${backupAge} day(s) ago.`} <button className="font-semibold underline" onClick={() => go("Backup")}>Back up now</button></Notice>
      )}
      <div className={`grid gap-4 sm:grid-cols-2 ${canSeeCost ? "xl:grid-cols-5" : "xl:grid-cols-3"}`}>
        <Stat title="Product Types" value={db.products.filter((p) => p.status === "Active").length} detail="Active products" icon={<Package size={18} />} onClick={() => go("Inventory", "products")} />
        {canSeeCost && <Stat title="Stock Value" value={value} format={money} detail="Quantity × latest unit cost" tone="violet" icon={<Boxes size={18} />} onClick={() => go("Inventory", "products")} />}
        <Stat title="Low Stock" value={atMinimum.length} detail={`${atMinimum.length} at minimum · ${stockAlerts.length - atMinimum.length} at mid level`} tone="amber" icon={<AlertTriangle size={18} />} onClick={() => go("Inventory", "products")} />
        <Stat title="Active Employees" value={db.employees.filter((e) => e.status === "Active").length} detail="Currently on the register" icon={<Users size={18} />} onClick={() => go("Employees")} />
        {canSeeCost && <Stat title="Damaged This Month" value={damagedValueThisMonth} format={money} detail="Damage / loss value" tone="rose" icon={<AlertTriangle size={18} />} onClick={() => go("Inventory", "ledger")} />}
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Monthly stock flow" subtitle={`${month} · quantity received and issued`}>
          <div className="rc-chart space-y-4 p-2">
            <div>
              <div className="mb-2 flex items-center justify-between text-xs"><span className="font-semibold text-slate-700">Received</span><span className="font-bold text-[#1D4ED8]">{receivedThisMonth}</span></div>
              <div className="h-2.5 overflow-hidden rounded-full bg-slate-100"><div className="rc-bar-buy h-full rounded-full transition-[width] duration-500" style={{ width: `${receivedPct}%` }} /></div>
            </div>
            <div>
              <div className="mb-2 flex items-center justify-between text-xs"><span className="font-semibold text-slate-700">Issued</span><span className="font-bold text-[#0F766E]">{issuedThisMonth}</span></div>
              <div className="h-2.5 overflow-hidden rounded-full bg-slate-100"><div className="rc-bar-issue h-full rounded-full transition-[width] duration-500" style={{ width: `${issuedPct}%` }} /></div>
            </div>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2 border-t border-slate-100 pt-3">
            <button className={`${btnGhost} w-full`} onClick={() => go("Employees")}><Users size={15} /> {db.employees.filter((e) => e.status === "Active").length} active staff</button>
            <button className={`${btnGhost} w-full`} onClick={() => go("Assets")}><Monitor size={15} /> {db.assets.filter((a) => a.status === "Assigned").length}/{db.assets.length} assigned</button>
          </div>
        </Card>
        <div className="min-w-0 lg:col-span-2">
          <Card title="Quick actions" subtitle="Jump into the workflows that keep stock moving.">
            <div className="grid gap-3 sm:grid-cols-2">
              {[
                { label: "Receive stock", detail: "Record a new challan", icon: Upload, action: () => go("Inventory", "receiving") },
                { label: "Issue stock", detail: "Distribute to a department", icon: ClipboardCheck, action: () => go("Inventory", "distribution") },
                { label: "Review history", detail: "Ledger and adjustments", icon: History, action: () => go("Inventory", "ledger") },
                { label: "Open reports", detail: "Export operational views", icon: Download, action: () => go("Inventory", "reports") },
              ].map((a) => {
                const Icon = a.icon;
                return (
                  <button key={a.label} className="rc-quick group flex items-center gap-3 rounded-xl border p-3 text-left transition" onClick={a.action}>
                    <span className="flex h-10 w-10 flex-none items-center justify-center rounded-xl"><Icon size={18} /></span>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-slate-800">{a.label}</span>
                      <span className="mt-0.5 block text-[11px] text-slate-500">{a.detail}</span>
                    </span>
                  </button>
                );
              })}
            </div>
          </Card>
        </div>
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <div className="min-w-0 xl:col-span-2">
          <Card
            title="Recent activity"
            subtitle="Who did what across the system"
            action={ctx.can("audit.view") ? <button className="text-sm font-semibold text-[#1D4ED8]" onClick={() => go("Audit")}>Full audit log</button> : undefined}
          >
            {recent.length === 0 ? <Empty text="No activity yet. Actions you perform appear here." /> : (
              <ol className="rc-feed">
                {recent.map((a) => (
                  <li key={a.id} className="rc-feed-item">
                    <span className="rc-feed-avatar" data-tone={avatarTone(a.userName)}>{initials(a.userName)}</span>
                    <div className="min-w-0 flex-1">
                      <p className="rc-feed-line"><strong>{a.userName}</strong> <span>{a.action.toLowerCase()}</span> <em>{a.module}</em></p>
                      {a.detail && <p className="rc-feed-detail">{a.detail}</p>}
                    </div>
                    <time className="rc-feed-time" dateTime={a.at} title={new Date(a.at).toLocaleString()}>{timeAgo(a.at, now)}</time>
                  </li>
                ))}
              </ol>
            )}
          </Card>
        </div>
        <Card title="Pending Approvals" action={<button className="text-sm font-semibold text-[#1D4ED8]" onClick={() => go("Approvals")}>View all</button>}>
          {pending.length === 0 ? <Empty text="Nothing is waiting for approval." /> : (
            <div className="space-y-3">
              {pending.slice(0, 5).map((a) => (
                <div key={a.id} className="flex items-start gap-3 rounded-xl border border-slate-100 p-3 transition hover:border-[#BFDBFE]">
                  <Clock size={18} className="mt-0.5 text-[#B45309]" />
                  <div className="min-w-0"><p className="text-sm font-semibold text-slate-800">{a.title}</p><p className="mt-1 text-xs text-slate-500">{a.detail} · by {a.requestedByName}</p></div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card title="Top issued products" subtitle="Quantity issued in the last 90 days">
          {topIssued.length === 0 ? <Empty tone="violet" text="Nothing issued in the last 90 days." /> : (
            <ol className="rc-top-issued">
              {topIssued.map((x, i) => (
                <li key={x.id}>
                  <span className="rc-top-rank" data-rank={i + 1}>{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-sm font-semibold text-slate-800">{x.product?.name ?? "Unknown product"}</span>
                      <span className="shrink-0 text-xs font-bold text-slate-700">{x.qty.toLocaleString()} <span className="font-medium text-slate-400">{x.product?.baseUnit ?? ""}</span></span>
                    </div>
                    <div className="rc-top-bar"><span style={{ width: `${Math.max(4, (x.qty / topMax) * 100)}%`, animationDelay: `${i * 70}ms` }} /></div>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </Card>
        <Card title="Low Stock Alerts" subtitle="Red at minimum, amber at mid level" action={<AlertTriangle size={19} className="text-amber-500" />}>
          {stockAlerts.length === 0 ? <Empty tone="amber" text="No low-stock items." /> : (
            <div className="space-y-3">
              {stockAlerts.slice(0, 8).map((a) => (
                <button key={a.product.id} type="button" onClick={() => go("Inventory", "products")} className={`flex w-full items-center gap-3 rounded-xl p-3 text-left ${a.level === "min" ? "bg-[#FEF2F2]" : "bg-[#FFFBEB]"}`}>
                  <Img src={a.product.image} alt={a.product.name} className="h-10 w-10" />
                  <div className="flex-1"><p className="text-sm font-semibold text-slate-800">{a.product.name}</p><p className="text-xs text-slate-500">Minimum {a.product.minStock}{a.product.midStock ? ` · mid ${a.product.midStock}` : ""} {a.product.baseUnit}</p></div>
                  <Badge>{`${a.level === "min" ? "Minimum" : "Mid"} · ${a.qty}`}</Badge>
                </button>
              ))}
            </div>
          )}
        </Card>
        <Card title="Dead / Slow-moving Stock" subtitle={`No issue for ${db.settings.deadStockDays}+ days`}>
          {dead.length === 0 ? <Empty text="No dead stock detected." /> : (
            <div className="space-y-3">
              {dead.slice(0, 6).map((x) => (
                <div key={x.product.id} className="flex items-center justify-between rounded-xl border border-slate-100 p-3 text-sm transition hover:border-[#99F6E4]">
                  <span className="font-medium text-slate-800">{x.product.name}</span><span className="text-slate-500">{x.days} days idle · {money((stock[x.product.id] ?? 0) * x.product.unitCost)}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

    </div>
  );
}

/* =========================================================
   APPROVALS
========================================================= */

function Approvals({ ctx }: { ctx: Ctx }) {
  const { db, user, can, run } = ctx;
  const [comments, setComments] = useState<Record<string, string>>({});
  const pending = db.approvals.filter((a) => a.status === "Pending");
  const history = db.approvals.filter((a) => a.status !== "Pending");

  function decide(id: string, decision: "Approved" | "Rejected", title: string) {
    run((d) => decideApproval(d, id, decision, user, can("approve"), comments[id] ?? ""), { module: "Approvals", action: decision, detail: title });
  }

  const decided = history.length;
  const ownPending = pending.filter((a) => a.requestedBy === user.id).length;

  return (
    <div className="space-y-6" data-rc-module="approvals">
      <ModuleHero
        eyebrow="Control centre"
        title="Approvals"
        description="Review decisions that need an authorized approver. Nobody can approve a request they raised themselves."
        artVariant="approvals"
        tone="amber"
        tags={[`${pending.length} pending`, `${decided} decided`, `${ownPending} awaiting another approver`]}
      />
      {!can("approve") && <Notice tone="amber">Your role cannot approve requests. You can follow the status of your own requests here.</Notice>}
      <Card title={`Pending (${pending.length})`}>
        {pending.length === 0 ? <Empty text="No pending requests." /> : (
          <div className="space-y-3">
            {pending.map((a) => {
              const own = a.requestedBy === user.id;
              return (
                <div key={a.id} className="rc-approval-card rounded-xl border border-slate-200 p-4 transition hover:shadow-sm">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div><p className="font-semibold text-slate-900">{a.title}</p><p className="mt-1 text-sm text-slate-600">{a.detail}</p><p className="mt-1 text-xs text-slate-500">Requested by {a.requestedByName} · {new Date(a.requestedAt).toLocaleString()}</p></div>
                    <Badge>Pending</Badge>
                  </div>
                  {can("approve") && (
                    own ? <p className="mt-3 text-xs text-[#B45309]">You requested this, so another approver must decide.</p> : (
                      <div className="mt-3 flex flex-wrap gap-2">
                        <input aria-label={`Comment for ${a.title}`} className={`${inputCls} max-w-sm`} placeholder="Comment (required to reject)" value={comments[a.id] ?? ""} onChange={(e) => setComments({ ...comments, [a.id]: e.target.value })} />
                        <button className={btnPrimary} onClick={() => decide(a.id, "Approved", a.title)}>Approve</button>
                        <button className={btnDanger} onClick={() => decide(a.id, "Rejected", a.title)}>Reject</button>
                      </div>
                    )
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>
      <Card title="History">
        <Table heads={["Request", "Requested by", "Decision", "Decided by", "Comment"]} min={800} empty="No decisions yet.">
          {history.map((a) => (
            <tr key={a.id} className="hover:bg-slate-50"><td className={td}><p className="font-medium">{a.title}</p><p className="text-xs text-slate-500">{a.detail}</p></td><td className={td}>{a.requestedByName}<p className="text-xs text-slate-500">{new Date(a.requestedAt).toLocaleString()}</p></td><td className={td}><Badge>{a.status}</Badge></td><td className={td}>{a.decidedBy}<p className="text-xs text-slate-500">{a.decidedAt && new Date(a.decidedAt).toLocaleString()}</p></td><td className={td}>{a.comment || "—"}</td></tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}

/* =========================================================
   USERS & ACCESS
========================================================= */

function UsersPage({ ctx }: { ctx: Ctx }) {
  const { db, user, run, notify, flush, reload } = ctx;
  const isSA = user.role === "Super Admin";
  const creatable = ROLES.filter((r) => isSA || RANK[r] > RANK[user.role]);
  const ids = {
    name: useId(),
    role: useId(),
    employee: useId(),
    username: useId(),
    email: useId(),
    password: useId(),
    resetUser: useId(),
    resetPassword: useId(),
  };
  const blankForm = () => ({ name: "", role: creatable[0] ?? "Receptionist", employeeId: "", username: "", email: "", password: "" });
  const [f, setF] = useState(blankForm);
  const [reset, setReset] = useState({ userId: "", password: "" });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const activeSuperAdmins = db.users.filter((u) => u.role === "Super Admin" && u.active).length;

  async function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = f.name.trim();
    const username = f.username.trim();
    const email = f.email.trim();
    const nextErrors: Record<string, string> = {};
    if (name.length < 2 || name.length > 120) nextErrors.name = "Enter a full name between 2 and 120 characters.";
    if (!USERNAME_RE.test(username)) nextErrors.username = "Use 3-32 letters, numbers, dot, dash or underscore.";
    if (email.length > 254 || !EMAIL_RE.test(email)) nextErrors.email = "Enter a valid email address.";
    if (f.password.length < 8) nextErrors.password = "Use at least 8 characters.";
    if (!creatable.includes(f.role)) nextErrors.role = "You cannot create a user at this level.";
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length) return;

    setBusy(true);
    try {
      // The server owns the registry and credential write; pending local saves
      // must not race with it. Its poll will publish the new account to the UI.
      await flush?.();
      const res = await fetch("/api/auth/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name,
          role: f.role,
          employeeId: f.employeeId,
          username: username,
          email: email,
          password: f.password,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const message = data.error ?? "Could not create the account.";
        notify(typeof message === "string" ? message : "Could not create the account.", "error");
        return;
      }
      notify("Account created with a temporary password. The user must change it at their first sign-in.");
      // Show the new account at once instead of waiting for the next background refresh.
      await reload?.();
      setF(blankForm());
      setErrors({});
    } catch {
      notify("Could not create the account. Please try again.", "error");
    } finally {
      setBusy(false);
    }
  }

  async function resetPassword(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    try {
      await flush?.();
      const res = await fetch("/api/auth/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: reset.userId, password: reset.password }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        notify("Temporary password saved. That user was signed out everywhere and must change it at their next sign-in.");
        setReset({ userId: "", password: "" });
      } else {
        const message = data.error ?? "Could not set the temporary password.";
        notify(typeof message === "string" ? message : "Could not set the temporary password.", "error");
      }
    } catch {
      notify("Could not set the temporary password.", "error");
    } finally {
      setBusy(false);
    }
  }

  async function deactivate(u: ManagedUser) {
    if (u.id === user.id) { notify("You cannot deactivate yourself.", "error"); return; }
    if (u.role === "Super Admin" && u.active && activeSuperAdmins === 1) {
      notify("The last active Super Admin cannot be deactivated or demoted.", "error");
      return;
    }
    if (!isSA && RANK[u.role] <= RANK[user.role]) { notify("You cannot manage a user at an equal or higher level.", "error"); return; }
    const consequence = isSA
      ? "They will be signed out everywhere immediately and cannot sign in until reactivated."
      : "The server checks your authority first. If allowed, they are signed out everywhere immediately; otherwise you will see an error instead of a fake approval.";
    if (!window.confirm(`Deactivate ${u.name}? ${consequence}`)) return;

    setBusy(true);
    try {
      await flush?.();
      const res = await fetch("/api/auth/account-update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: u.id, active: false }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const message = data.error ?? "Deactivation was not applied.";
        notify(typeof message === "string" ? message : "Deactivation was not applied.", "error");
        return;
      }
      notify(`${u.name} was deactivated and signed out everywhere. The list will refresh from the server.`);
    } catch {
      notify("Deactivation was not applied. Please try again.", "error");
    } finally {
      setBusy(false);
    }
  }

  async function reactivate(u: ManagedUser) {
    if (!window.confirm(`Reactivate ${u.name}? They will be able to sign in again immediately.`)) return;
    setBusy(true);
    try {
      await flush?.();
      const res = await fetch("/api/auth/account-update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: u.id, active: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const message = data.error ?? "Could not reactivate the account.";
        notify(typeof message === "string" ? message : "Could not reactivate the account.", "error");
        return;
      }
      notify(`${u.name} can sign in again. The list will refresh from the server.`);
    } catch {
      notify("Could not reactivate the account. Please try again.", "error");
    } finally {
      setBusy(false);
    }
  }

  async function toggleBackup(u: ManagedUser) {
    const next = !u.backupAccess;
    const consequence = next
      ? "They will be able to download full database backups."
      : "They will no longer be able to download database backups.";
    if (!window.confirm(`${next ? "Grant" : "Remove"} backup access for ${u.name}? ${consequence}`)) return;
    setBusy(true);
    try {
      await flush?.();
      const res = await fetch("/api/auth/account-update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId: u.id, backupAccess: next }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const message = data.error ?? "Could not change backup access.";
        notify(typeof message === "string" ? message : "Could not change backup access.", "error");
        return;
      }
      notify(`Backup access ${next ? "granted to" : "removed from"} ${u.name}. The list will refresh from the server.`);
    } catch {
      notify("Could not change backup access. Please try again.", "error");
    } finally {
      setBusy(false);
    }
  }

  function togglePerm(role: Role, perm: Perm) {
    run(
      (d) => {
        const has = d.perms[role].includes(perm);
        const next = has ? d.perms[role].filter((x) => x !== perm) : [...d.perms[role], perm];
        return { db: { ...d, perms: { ...d.perms, [role]: next } }, message: "Permission updated." };
      },
      { module: "Users", action: "Change permission", detail: `${role}: ${perm}` }
    );
  }

  const activeUsers = db.users.filter((u) => u.active).length;
  const pendingDeactivation = db.approvals.filter((a) => a.kind === "userDeactivate" && a.status === "Pending").length;

  return (
    <div className="space-y-6" data-rc-module="access">
      <ModuleHero
        eyebrow="Administration"
        title="Users & Access"
        description="Company-owned accounts, temporary credentials and role-based access, enforced on the server."
        artVariant="access"
        tone="violet"
        tags={[`${activeUsers} active users`, `${activeSuperAdmins} Super Admin${activeSuperAdmins === 1 ? "" : "s"}`, `${pendingDeactivation} deactivation pending`]}
      />
      <Notice tone="amber">The last active Super Admin cannot be deactivated or demoted. At least one Super Admin must remain active.</Notice>
      <Notice>Hierarchy rule: you can only manage users below your own level. The server enforces this and revokes sessions when an account is deactivated; history is always preserved.</Notice>

      <Card title="Add User" subtitle="The initial password is temporary and must be changed at the first sign-in.">
        <form onSubmit={add} className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <LabeledField label="Full name *" htmlFor={ids.name} error={errors.name}>
            <input className={inputCls} required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
          </LabeledField>
          <LabeledField label="Role *" htmlFor={ids.role} error={errors.role}>
            <select className={inputCls} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>{creatable.map((r) => <option key={r}>{r}</option>)}</select>
          </LabeledField>
          <LabeledField label="Linked employee (optional)" htmlFor={ids.employee}>
            <select className={inputCls} value={f.employeeId} onChange={(e) => setF({ ...f, employeeId: e.target.value })}>
              <option value="">None</option>
              {db.employees.filter((e) => e.status === "Active").map((e) => <option key={e.id} value={e.id}>{e.empId} — {e.name}</option>)}
            </select>
          </LabeledField>
          <LabeledField label="Username *" htmlFor={ids.username} error={errors.username} hint="3-32 letters, digits, dot, dash or underscore">
            <input className={inputCls} required autoComplete="off" pattern="[A-Za-z0-9._\-]{3,32}" title="3-32 letters, digits, dot, dash or underscore" value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} />
          </LabeledField>
          <LabeledField label="Email *" htmlFor={ids.email} error={errors.email}>
            <input className={inputCls} required type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} />
          </LabeledField>
          <LabeledField label="Initial password * (temporary)" htmlFor={ids.password} error={errors.password} hint="At least 8 characters; the user must change it at first sign-in">
            <input className={inputCls} required type="password" minLength={8} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
          </LabeledField>
          <div className="flex items-end"><button className={btnPrimary} type="submit" disabled={busy || !creatable.length}><Plus size={16} /> Create account</button></div>
        </form>
      </Card>

      {isSA && (
        <Card title="Set / reset password" subtitle="Issues a temporary password, signs the user out everywhere and forces a password change at their next sign-in.">
          <form onSubmit={resetPassword} className="grid gap-4 sm:grid-cols-3">
            <LabeledField label="User" htmlFor={ids.resetUser}>
              <select className={inputCls} required value={reset.userId} onChange={(e) => setReset({ ...reset, userId: e.target.value })}>
                <option value="">Select</option>
                {db.users.map((u) => <option key={u.id} value={u.id}>{u.name} — {u.role}</option>)}
              </select>
            </LabeledField>
            <LabeledField label="New temporary password (min 8)" htmlFor={ids.resetPassword} hint="Forced change at the next sign-in">
              <input className={inputCls} required type="password" minLength={8} value={reset.password} onChange={(e) => setReset({ ...reset, password: e.target.value })} />
            </LabeledField>
            <div className="flex items-end"><button className={btnPrimary} type="submit" disabled={busy}>Save temporary password</button></div>
          </form>
        </Card>
      )}

      <Card title={`Users (${db.users.length})`}>
        <Table heads={["User", "Username", "Email", "Role", "Linked employee", "Created by", "Backup access", "Status", "Actions"]} min={1200} empty="No users.">
          {db.users.map((u: ManagedUser) => {
            const pendingReq = db.approvals.some((a) => a.kind === "userDeactivate" && a.refId === u.id && a.status === "Pending");
            const lastActiveSuperAdmin = u.role === "Super Admin" && u.active && activeSuperAdmins === 1;
            return (
              <tr key={u.id} className="hover:bg-slate-50">
                <td className={`${td} font-semibold`}>{u.name}</td>
                <td className={td}>{identityCell(u.username)}</td>
                <td className={td}>{identityCell(u.email)}</td>
                <td className={td}>{u.role}</td>
                <td className={td}>{db.employees.find((e) => e.id === u.employeeId)?.name ?? "—"}</td>
                <td className={td}>{u.createdBy}<p className="text-xs text-slate-500">{u.createdAt}</p></td>
                <td className={td}>
                  {u.role === "Super Admin" ? <Badge>Always</Badge> : isSA ? (
                    <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
                      <input aria-label={`Backup access for ${u.name}`} type="checkbox" disabled={busy} checked={u.backupAccess} onChange={() => toggleBackup(u)} />
                      {u.backupAccess ? "Granted" : "Not granted"}
                    </label>
                  ) : <Badge>{u.backupAccess ? "Granted" : "Not granted"}</Badge>}
                </td>
                <td className={td}><Badge>{u.active ? "Active" : "Inactive"}</Badge>{pendingReq && <p className="mt-1"><Badge>Deactivation pending</Badge></p>}</td>
                <td className={td}>
                  {u.active ? (
                    <button
                      className={btnDanger}
                      disabled={busy || pendingReq || lastActiveSuperAdmin}
                      title={lastActiveSuperAdmin ? "The last active Super Admin cannot be deactivated or demoted." : undefined}
                      onClick={() => deactivate(u)}
                    >
                      {lastActiveSuperAdmin ? "Protected — last Super Admin" : isSA ? "Deactivate" : "Request deactivation"}
                    </button>
                  ) : (
                    <button className={btnGhost} disabled={busy} onClick={() => reactivate(u)}>Reactivate</button>
                  )}
                </td>
              </tr>
            );
          })}
        </Table>
      </Card>

      <Card title="Permission Matrix" subtitle="Only the Super Admin can change permissions. Super Admin always has every permission.">
        <Table heads={["Permission", "Super Admin", "Sub Admin", "Manager", "Receptionist"]} min={800}>
          {PERMS.map(([key, label]) => (
            <tr key={key} className="hover:bg-slate-50">
              <td className={`${td} font-medium`}>{label}</td>
              <td className={td}><Badge>Yes</Badge></td>
              {(["Sub Admin", "Manager", "Receptionist"] as Role[]).map((role) => (
                <td key={role} className={td}>
                  <input type="checkbox" aria-label={`${role} ${label}`} disabled={!isSA} checked={db.perms[role].includes(key)} onChange={() => togglePerm(role, key)} />
                </td>
              ))}
            </tr>
          ))}
        </Table>
        <p className="mt-3 text-xs text-slate-500">Database backup is not part of this matrix: only the Super Admin can back up by default, and can grant backup access to individual users above.</p>
      </Card>
    </div>
  );
}

/* =========================================================
   AUDIT LOG
========================================================= */

function AuditPage({ ctx }: { ctx: Ctx }) {
  const { db } = ctx;
  const [q, setQ] = useState("");
  const [mod, setMod] = useState("All");
  const [who, setWho] = useState("All");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const modules = useMemo(() => ["All", ...Array.from(new Set(db.audit.map((a) => a.module)))], [db.audit]);
  const people = useMemo(() => ["All", ...Array.from(new Set(db.audit.map((a) => a.userName)))], [db.audit]);

  const rows = useMemo(
    () =>
      [...db.audit].reverse().filter((a) => {
        const day = a.at.slice(0, 10);
        return (
          (mod === "All" || a.module === mod) &&
          (who === "All" || a.userName === who) &&
          (!from || day >= from) &&
          (!to || day <= to) &&
          `${a.action} ${a.detail} ${a.userName}`.toLowerCase().includes(q.toLowerCase())
        );
      }),
    [db.audit, mod, who, q, from, to]
  );

  const moduleCount = modules.length - 1;
  const peopleCount = people.length - 1;

  return (
    <div className="space-y-6" data-rc-module="audit">
      <ModuleHero
        eyebrow="Accountability"
        title="Audit Log"
        description="A tamper-evident record of who did what and when. This screen never edits or deletes history."
        artVariant="audit"
        tags={[`${db.audit.length} entries`, `${moduleCount} module${moduleCount === 1 ? "" : "s"}`, `${peopleCount} people`]}
        actions={<ExportMenu title="Audit log" file="audit-log" rows={[["When", "User", "Role", "Module", "Action", "Detail"], ...rows.map((a) => [a.at, a.userName, a.role, a.module, a.action, a.detail])]} />}
      />
      <Card>
        <div className="mb-4 grid gap-3 md:grid-cols-2 xl:grid-cols-6">
          <input aria-label="Search audit action or detail" className={`${inputCls} md:col-span-2`} placeholder="Search action or detail..." value={q} onChange={(e) => setQ(e.target.value)} />
          <select aria-label="Filter audit by module" className={inputCls} value={mod} onChange={(e) => setMod(e.target.value)}>{modules.map((m) => <option key={m}>{m}</option>)}</select>
          <select aria-label="Filter audit by user" className={inputCls} value={who} onChange={(e) => setWho(e.target.value)}>{people.map((p) => <option key={p}>{p}</option>)}</select>
          <div className="flex min-w-0 gap-2 md:col-span-2"><input type="date" className={`${inputCls} min-w-0 flex-1`} value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From date" /><input type="date" className={`${inputCls} min-w-0 flex-1`} value={to} onChange={(e) => setTo(e.target.value)} aria-label="To date" /></div>
        </div>
        <Table heads={["When", "User", "Role", "Module", "Action", "Detail"]} min={950} empty="No audit entries match.">
          {rows.slice(0, 500).map((a) => (
            <tr key={a.id} className="hover:bg-slate-50">
              <td className={td}>{new Date(a.at).toLocaleString()}</td><td className={td}>{a.userName}</td><td className={td}>{a.role}</td>
              <td className={td}>{a.module}</td><td className={`${td} font-medium`}>{a.action}</td><td className={td}>{a.detail}</td>
            </tr>
          ))}
        </Table>
        {rows.length > 500 && <p className="mt-3 text-xs text-slate-500">Showing the latest 500 of {rows.length} entries. Use Export CSV for all of them.</p>}
      </Card>
      <Notice>Audit records are kept for accountability and cannot be edited or deleted from this screen. Export the log if you need a permanent copy.</Notice>
    </div>
  );
}

/* =========================================================
   BACKUP & SETTINGS
========================================================= */

function BackupPage({ ctx }: { ctx: Ctx }) {
  const { db, user, can, run, notify } = ctx;
  const isSA = user.role === "Super Admin";
  const [nums, setNums] = useState({ dead: String(db.settings.deadStockDays) });
  const [backupWarnings, setBackupWarnings] = useState<string[]>([]);
  const sizeKb = useMemo(() => Math.round(JSON.stringify(db).length / 1024), [db]);

  async function download() {
    if (!can("backup")) {
      notify("You do not have backup permission.", "error");
      return;
    }
    setBackupWarnings([]);
    try {
      const d = new Date();
      const stamp = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}-${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}`;
      const res = await fetch("/api/db?action=backup", { cache: "no-store" });
      if (!res.ok) {
        notify(res.status === 403 ? "You do not have backup permission." : "Backup failed.", "error");
        return;
      }
      const body = await res.text();
      // A degraded backup can still be downloaded. Only an explicit warnings
      // array returned by the server produces a notice; nothing is invented.
      try {
        const parsed = JSON.parse(body) as { warnings?: unknown };
        if (parsed && Array.isArray(parsed.warnings)) {
          setBackupWarnings(parsed.warnings.filter((w): w is string => typeof w === "string" && w.trim().length > 0));
        }
      } catch {
        // The file is still downloaded unchanged if it cannot be parsed.
      }
      const blob = new Blob([body], { type: res.headers.get("content-type") || "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `pids-backup-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      notify("Backup downloaded.", "ok");
    } catch {
      notify("Backup failed.", "error");
    }
  }

  function restore(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    if (!isSA) {
      notify("Only the Super Admin can restore a backup.", "error");
      return;
    }
    file
      .text()
      .then((text) => {
        const restored = normalizeDb(JSON.parse(text));
        if (!restored) {
          notify("This file is not a valid PIDS backup.", "error");
          return;
        }
        if (!window.confirm("Restore this backup? Current data on the server will be replaced with the selected file, including accounts and attachments. This cannot be undone.")) return;
        const raw = JSON.parse(text);
        fetch("/api/db?action=restore", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ state: JSON.stringify(restored), attachments: raw._attachments?.files ?? [] }),
        }).then(async (res) => {
          if (!res.ok) {
            const error = await res.json().catch(() => ({ error: "Restore failed." })) as { error?: string };
            notify(error.error ?? "Restore failed.", "error");
            return;
          }
          // Re-read authoritative state and version. Pushing the parsed backup
          // locally would keep the pre-restore version and cause the next save
          // to conflict (and would discard server-side restore auditing).
          if (!ctx.reload) {
            notify("Backup restored, but reload is unavailable; refresh manually.", "error");
            return;
          }
          ctx.reload().then((ok) => {
            if (ok) ctx.notify("Backup restored.", "ok");
          }).catch(() => notify("Restore failed.", "error"));
        }).catch(() => notify("Restore failed.", "error"));
      })
      .catch(() => notify("Could not read this backup file.", "error"));
  }

  function saveNumbers(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const dead = Math.floor(Number(nums.dead));
    run(
      (d) => {
        if (!(dead >= 1)) return fail(d, "Dead stock days must be a whole number of 1 or more.");
        return { db: { ...d, settings: { ...d.settings, deadStockDays: dead } }, message: "Settings saved." };
      },
      { module: "Settings", action: "Thresholds", detail: `dead stock ${dead} days` }
    );
  }

  const last = db.settings.lastBackupAt;

  const backupLabel = last ? new Date(last).toLocaleDateString() : "Never";

  return (
    <div className="space-y-6" data-rc-module="backup">
      <ModuleHero
        eyebrow="Administration"
        title="Backup & Settings"
        description="Protect the shared database with controlled downloads and a Super Admin-only restore path."
        artVariant="backup"
        tone="teal"
        tags={[`Last backup ${backupLabel}`, `${sizeKb} KB data set`, `${db.ledger.length} ledger entries`]}
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <Stat title="Last Backup" value={last ? new Date(last).toLocaleDateString() : "Never"} detail={last ? new Date(last).toLocaleTimeString() : "Download a backup now"} tone={last ? "emerald" : "rose"} icon={<Database size={18} />} />
        <Stat title="Data Size" value={`${sizeKb} KB`} detail="Size of the whole data set" tone="violet" icon={<Boxes size={18} />} />
        <Stat title="Stock History Entries" value={db.ledger.length} detail={`${db.audit.length} audit entries`} icon={<History size={18} />} />
      </div>

      <Card title="Database Backup" subtitle="The backup file contains all data including images and challan copies.">
        <div className="flex flex-wrap items-center gap-3">
          <button className={btnPrimary} disabled={!can("backup")} onClick={download}><Download size={16} /> Download Backup</button>
          {isSA && (
            <label htmlFor="restore-backup-file" className={`${btnGhost} cursor-pointer`}>
              <Upload size={15} /> Restore from file
              <input id="restore-backup-file" aria-label="Restore from backup file" type="file" accept="application/json,.json" className="sr-only" onChange={restore} />
            </label>
          )}
        </div>
        {backupWarnings.length > 0 && (
          <div role="alert" className="mt-4 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] p-4 text-sm text-[#B45309]">
            <p className="font-semibold">Backup completed with warnings:</p>
            <ul className="mt-2 list-disc pl-5">
              {backupWarnings.map((warning, i) => <li key={i}>{warning}</li>)}
            </ul>
          </div>
        )}
        {!can("backup") && <p className="mt-3 text-xs text-[#B45309]">You do not have backup permission. Ask the Super Admin to grant it in Users & Access.</p>}
        {!isSA && can("backup") && <p className="mt-3 text-xs text-slate-500">Restoring a backup is reserved for the Super Admin.</p>}
      </Card>

      {isSA ? (
        <Card title="Thresholds">
          <form onSubmit={saveNumbers} className="grid gap-4 sm:grid-cols-2">
            <Field label="Dead stock after (days without issue)"><input type="number" min="1" className={inputCls} value={nums.dead} onChange={(e) => setNums({ ...nums, dead: e.target.value })} /></Field>
            <div className="flex items-end"><button className={btnPrimary} type="submit">Save</button></div>
          </form>
        </Card>
      ) : (
        <Notice>Thresholds can only be changed by the Super Admin.</Notice>
      )}
    </div>
  );
}
/* ---------------------------------------------
   STOCK ALERTS - a compact pop-up plus a header signal, driven by each
   product's Minimum (red) and Mid (amber) stock alert levels. Dismissing only
   hides them on this screen; an alert clears when stock rises above its level.
   --------------------------------------------- */

function StockAlertPopup({
  alerts,
  onOpenProduct,
}: {
  alerts: StockAlert[];
  onOpenProduct: (productId: string) => void;
}) {
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const [open, setOpen] = useState(false);
  const rows = alerts.filter((a) => !dismissed.has(`${a.product.id}:${a.level}`));
  if (rows.length === 0) return null;
  const criticalCount = rows.filter((a) => a.level === "min").length;

  function dismiss(a: StockAlert) {
    setDismissed((prev) => new Set(prev).add(`${a.product.id}:${a.level}`));
  }

  return (
    <div className="rc-stock-popup-container" aria-label="Active stock alert popup" data-open={open}>
      <div className="rc-stock-popup-panel">
        <button type="button" className="rc-stock-popup-summary" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="rc-stock-popup-icon" data-level={criticalCount ? "critical" : "warning"}><AlertTriangle size={16} /></span>
          <span className="rc-stock-popup-title">
            <span className="rc-stock-popup-heading">Stock alerts on {rows.length} product{rows.length === 1 ? "" : "s"}</span>
            <span className="rc-stock-popup-sub">{open ? "Tap a product to open it" : `${rows[0].product.name}${rows.length > 1 ? ` and ${rows.length - 1} more` : ""}`}</span>
          </span>
          {criticalCount > 0 && <span className="rc-stock-popup-chip">{criticalCount} at minimum</span>}
          <ChevronRight size={16} className="rc-stock-popup-caret" />
        </button>

        {open && (
          <div className="rc-stock-popup-list">
            {rows.map((a) => {
              const critical = a.level === "min";
              const top = Math.max(a.product.midStock ?? 0, a.product.minStock, 1);
              const fill = Math.max(0, Math.min(100, (a.qty / top) * 100));
              return (
                <article key={`${a.product.id}:${a.level}`} role="status" data-level={critical ? "critical" : "warning"} className="rc-stock-popup">
                  <div className="rc-stock-popup-head">
                    <button type="button" className="rc-stock-popup-row" onClick={() => onOpenProduct(a.product.id)}>
                      <span className="rc-stock-popup-product">
                        <strong>{a.product.name}</strong>
                        <span>{a.product.code}</span>
                      </span>
                      <span className="rc-stock-popup-qty"><strong>{a.qty}</strong> {a.product.baseUnit}</span>
                    </button>
                    <button type="button" aria-label="Dismiss alert" title="Hide this popup only" onClick={() => dismiss(a)} className="rc-stock-popup-close"><X size={14} /></button>
                  </div>
                  <div className="rc-stock-popup-meter" aria-hidden="true">
                    <span style={{ width: `${fill}%` }} />
                    <i style={{ left: `${Math.min(100, (a.product.minStock / top) * 100)}%` }} />
                  </div>
                  <p className="rc-stock-popup-level">{critical ? `At minimum · alert at ${a.product.minStock}` : `Mid level · alert at ${a.product.midStock}`}</p>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function StockAlertRail({
  alerts,
  onOpen,
}: {
  alerts: StockAlert[];
  onOpen: () => void;
}) {
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const remaining = alerts.filter((a) => !dismissed.has(a.product.id));
  if (remaining.length === 0) return null;
  const critical = remaining.filter((a) => a.level === "min").length;

  function dismissAll() {
    setDismissed((prev) => {
      const next = new Set(prev);
      remaining.forEach((a) => next.add(a.product.id));
      return next;
    });
  }

  return (
    <div
      aria-live="polite"
      aria-label="Active stock alerts"
      className="hidden items-center gap-1 lg:flex"
    >
      <button
        type="button"
        onClick={onOpen}
        title="Open stock alerts in Notifications"
        className="inline-flex items-center gap-1.5 rounded-lg border border-[#F2D9A8] bg-[#FFF8EA] px-2 py-1 text-[11px] font-semibold text-[#96621D] transition hover:border-[#E0B36A] hover:bg-[#FEF0D5]"
      >
        <AlertTriangle size={13} />
        <span>{remaining.length} stock alert{remaining.length === 1 ? "" : "s"}</span>
        {critical > 0 && <span className="rounded-full bg-[#F59E0B] px-1.5 py-0.5 text-[9px] font-bold text-white">{critical} at minimum</span>}
      </button>
      <button
        type="button"
        aria-label="Dismiss alert"
        title="Hide this header signal (the alert stays active until stock recovers)"
        onClick={dismissAll}
        className="rounded p-1 text-[#9A7A4A] transition hover:bg-[#F4E7CE] hover:text-[#6B4B1D]"
      >
        <X size={12} />
      </button>
    </div>
  );
}
