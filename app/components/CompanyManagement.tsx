"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { Dispatch, FormEvent, ReactNode, SetStateAction } from "react";
import { createPortal } from "react-dom";
import {
  AlertCircle, AlertTriangle, ArrowLeftRight, Building2, CalendarDays, CheckCircle2, ChevronDown,
  ChevronRight, ChevronUp, ClipboardCheck, ClipboardList, Eye, History, Layers3, MapPin,
  Package, Plus, Power, Printer, RotateCcw, Search, ShieldCheck, SlidersHorizontal, Tag as TagIcon,
  ArrowLeft, Mail, Pencil, Phone, UserRound, Users, Wallet, Wrench, X,
} from "lucide-react";
import ImageUpload from "./ImageUpload";
import ExportMenu from "./ExportMenu";
import AssetCodeBoxes from "./AssetCodeBoxes";
import { ModuleHero } from "./AppVisuals";
import { AssetCategoryArt, AssetHeroArtwork, AssetReportMark, assetVisualKind } from "./AssetVisuals";
import {
  Badge, Card, Empty, Field, Img, Notice, Stat, Table, Tabs, bind, btnDanger, btnGhost, btnPrimary,
  td, inputCls, fadeIn, employeePossession, fail, makeId, money, pname, todayStr, upd,
  assetHolderLabel, assetReport, changeAssetCondition, transferAsset, verifyAsset, ASSET_REPORTS,
  type AssetReportId,
} from "./InventoryManagement";
import type { Asset, AssetHistoryEntry, AssetStatus, Company, Ctx, Db, Employee } from "./InventoryManagement";
import {
  changeAssetStatus, assignAsset, returnAssetToStore, clearEmployeeLiability,
} from "./InventoryManagement";
import {
  createAssets, markAssetFound, MAX_ASSETS_PER_REGISTRATION,
  employeeIdentityErrors, assetItems, availableUnits, assetItemKey,
  liveAssets, deleteAssets, updateAssetItem, assetDeleteBlocker, updateAsset,
  type AssetHolderType, type AssetItem, type EmployeeIdentityField,
} from "../../lib/inventory-ops";
import {
  OFFICE_TYPES, cleanText, companyDesignations, companyNames, designationBelongs, officeOptionLabel, parseDesignations,
} from "../../lib/org-rules";

type View = "companies" | "employees" | "assets";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Portal asset overlays out of animated page containers so fixed layers fill the viewport. */
function AssetPortal({ children }: { children: ReactNode }) {
  return typeof document === "undefined" ? null : createPortal(children, document.body);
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

function DialogCard({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useTrappedDialog(onClose);
  return (
    <div ref={ref} role="dialog" aria-label={title} className="rc-dialog">
      <Card
        title={title}
        action={<button type="button" onClick={onClose} aria-label={`Close ${title}`}><X size={18} /></button>}
      >
        {children}
      </Card>
    </div>
  );
}

function LabeledSearchBox({ value, onChange, placeholder, label }: { value: string; onChange: (v: string) => void; placeholder?: string; label: string }) {
  const id = useId();
  return (
    <div className="relative">
      <label htmlFor={id} className="sr-only">{label}</label>
      <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
      <input id={id} aria-label={label} className={`${inputCls} pl-9`} value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder} />
    </div>
  );
}

export default function CompanyManagement({ ctx, view }: { ctx: Ctx; view: View }) {
  if (view === "companies") return <Companies ctx={ctx} />;
  if (view === "employees") return <Employees ctx={ctx} />;
  if (view === "assets") return <Assets ctx={ctx} />;
}


const deptName = (db: Db, id: string) => {
  const d = db.departments.find((x) => x.id === id);
  return d ? `${db.companies.find((c) => c.id === d.companyId)?.code ?? ""} · ${d.name}` : "—";
};

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

/* =========================================================
   COMPANIES, OFFICES AND DEPARTMENTS
========================================================= */

type CompanyForm = Omit<Company, "id" | "createdAt" | "updatedAt">;
const blankCompany: CompanyForm = {
  name: "", code: "", type: "Office", officeCategory: "Office", location: "", address: "",
  phone: "", email: "", manager: "", status: "Active", logo: "",
};

function Companies({ ctx }: { ctx: Ctx }) {
  const { db, can, run } = ctx;
  const allowed = can("company.manage");
  const [show, setShow] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [f, setF] = useState<CompanyForm>(blankCompany);
  // True while the user is typing an office type that is not in the list yet.
  const [newType, setNewType] = useState(false);
  // Office Name choice when adding: an existing company name, "__new", or "" (nothing picked).
  const [nameChoice, setNameChoice] = useState("");
  // Designations typed in the form (one per line): the list of a new company, or extra ones for an existing company.
  const [designationText, setDesignationText] = useState("");
  const [q, setQ] = useState("");
  const [office, setOffice] = useState("All");
  const [status, setStatus] = useState("All");
  const [open, setOpen] = useState<string[]>([]);
  const [dept, setDept] = useState<{ companyId: string; id: string | null; code: string; name: string; head: string } | null>(null);

  const officeCount = db.companies.length;
  const activeOfficeCount = db.companies.filter((c) => c.status === "Active").length;
  const departmentCount = db.departments.length;
  const activeEmployeeCount = db.employees.filter((e) => e.status === "Active").length;
  const assetCount = db.assets.length;
  // Built-in office types plus any custom type already saved on an office, with "Other" kept last.
  const officeTypes = [...OFFICE_TYPES.filter((t) => t !== "Other"), ...db.companies.map((c) => c.type?.trim()).filter(Boolean)]
    .filter((t, i, all) => t !== "Other" && all.findIndex((x) => x.toLowerCase() === t.toLowerCase()) === i)
    .concat("Other");
  const names = companyNames(db.companies);
  // The designation list of the company picked (or being edited) in the form.
  const formSibling = editing
    ? db.companies.find((c) => c.id === editing)
    : nameChoice && nameChoice !== "__new" ? db.companies.find((c) => c.name.toLowerCase() === nameChoice.toLowerCase()) : undefined;
  const formDesignations = formSibling ? companyDesignations(db.companies, formSibling.id) : [];
  function openOfficeForm(c?: Company) {
    setEditing(c?.id ?? null);
    setF(c ? { name: c.name, code: c.code, type: c.type, officeCategory: c.officeCategory, location: c.location, address: c.address, phone: c.phone, email: c.email, manager: c.manager, status: c.status, logo: c.logo } : blankCompany);
    setNewType(false); setNameChoice(""); setDesignationText(""); setShow(true);
  }
  function pickCompany(value: string) {
    setNameChoice(value);
    setDesignationText("");
    if (value === "__new") { setF({ ...f, name: "" }); return; }
    // Selecting a company fills its Office Type automatically.
    const sibling = db.companies.find((c) => c.name.toLowerCase() === value.toLowerCase());
    setNewType(false);
    setF({ ...f, name: value, type: sibling?.type || f.type });
  }

  const list = useMemo(
    () =>
      db.companies.filter((c) => {
        const deps = db.departments.filter((d) => d.companyId === c.id).map((d) => `${d.name} ${d.code}`).join(" ");
        const text = `${c.name} ${c.code} ${c.type} ${c.location} ${c.manager} ${deps}`.toLowerCase();
        return text.includes(q.toLowerCase()) && (office === "All" || c.type === office) && (status === "All" || c.status === status);
      }),
    [db.companies, db.departments, q, office, status]
  );

  function saveCompany(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = cleanText(f.name);
    const code = f.code.trim().toUpperCase();
    const type = cleanText(f.type);
    const isNewCompany = !editing && nameChoice === "__new";
    const typed = parseDesignations(designationText);
    const ok = run(
      (d) => {
        if (!editing && !nameChoice) return fail(d, "Select a company in Office Name, or choose + Add new company.");
        if (!name || !code) return fail(d, "Office name and unique code are required.");
        if (name.length > 120) return fail(d, "Office name must be 120 characters or fewer.");
        if (!type) return fail(d, "Write the new office type, or pick one from the list.");
        if (type.length > 60) return fail(d, "Office type must be 60 characters or fewer.");
        if (d.companies.some((c) => c.id !== editing && c.code.toLowerCase() === code.toLowerCase())) {
          return fail(d, `The unique code ${code} is already used by another office.`);
        }
        const before = editing ? d.companies.find((c) => c.id === editing) : undefined;
        const renamed = before && before.name.toLowerCase() !== name.toLowerCase();
        const nameTaken = d.companies.some((c) => c.id !== editing && c.name.toLowerCase() === name.toLowerCase() && (!before || c.name.toLowerCase() !== before.name.toLowerCase()));
        if ((isNewCompany || renamed) && nameTaken) {
          return fail(d, isNewCompany ? "This company already exists. Pick it from the Office Name list to add another office." : "Another company already uses this name.");
        }
        if (isNewCompany && typed.length === 0) return fail(d, "Enter the new company's designations, one per line.");
        if (typed.some((x) => x.length > 80)) return fail(d, "Each designation must be 80 characters or fewer.");
        // Reuse the existing spelling when the typed type matches one already in use.
        const known = officeTypes.find((t) => t.toLowerCase() === type.toLowerCase());
        const sibling = editing ? before : d.companies.find((c) => c.name.toLowerCase() === name.toLowerCase());
        const current = sibling ? companyDesignations(d.companies, sibling.id) : [];
        const extra = typed.filter((x) => !current.some((y) => y.toLowerCase() === x.toLowerCase()));
        const designations = [...(editing ? before?.designations ?? current : current), ...extra];
        const data = { ...f, name, code, type: known ?? type, designations };
        if (editing && before) {
          // A corrected company name is applied to every office of that company,
          // so employees, assets and designations stay linked (they use the office id).
          const companies = d.companies.map((c) =>
            c.id === editing ? { ...c, ...data, updatedAt: todayStr() }
              : renamed && c.name.toLowerCase() === before.name.toLowerCase() ? { ...c, name, updatedAt: todayStr() } : c);
          return { db: { ...d, companies }, message: extra.length ? `Office updated. ${extra.length} designation(s) added.` : "Office updated." };
        }
        const c: Company = { id: makeId("c"), ...data, officeCategory: "Office", createdAt: todayStr(), updatedAt: todayStr() };
        return { db: { ...d, companies: [c, ...d.companies] }, message: isNewCompany ? "New company and office created." : "Office created." };
      },
      { module: "Companies", action: editing ? "Update office" : "Create office", detail: `${code} ${name}` }
    );
    if (ok) { setShow(false); setEditing(null); setF(blankCompany); setNewType(false); setNameChoice(""); setDesignationText(""); }
  }

  function toggleCompany(c: Company) {
    const empCount = db.employees.filter((e) => e.companyId === c.id && e.status === "Active").length;
    if (c.status === "Active" && empCount > 0 && !window.confirm(`Deactivate ${c.name}? ${empCount} active employee(s) will lose this office as their workplace. Records are preserved and the office can be reactivated.`)) return;
    run(
      (d) => ({ db: { ...d, companies: upd(d.companies, c.id, { status: c.status === "Active" ? "Inactive" : "Active", updatedAt: todayStr() }) }, message: "Company status updated." }),
      { module: "Companies", action: "Change status", detail: c.code }
    );
  }

  function saveDept(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!dept) return;
    const code = dept.code.trim().toUpperCase();
    const name = dept.name.trim();
    const ok = run(
      (d) => {
        if (!name) return fail(d, "Department name is required.");
        const siblings = d.departments.filter((x) => x.companyId === dept.companyId && x.id !== dept.id);
        if (siblings.some((x) => x.name.toLowerCase() === name.toLowerCase())) return fail(d, "This department already exists in the company.");
        if (code && siblings.some((x) => x.code.toLowerCase() === code.toLowerCase())) return fail(d, "This department code already exists.");
        if (dept.id) return { db: { ...d, departments: upd(d.departments, dept.id, { code, name, head: dept.head.trim() }) }, message: "Department updated." };
        return { db: { ...d, departments: [...d.departments, { id: makeId("d"), companyId: dept.companyId, code, name, head: dept.head.trim(), status: "Active" }] }, message: "Department added." };
      },
      { module: "Departments", action: dept.id ? "Update department" : "Create department", detail: name }
    );
    if (ok) setDept(null);
  }

  return (
    <div data-rc-module="organization" className="min-w-0 space-y-6">
      <ModuleHero
        eyebrow="Organization workspace · group structure"
        title="Organization"
        description="A connected view of offices, departments, people and tagged assets across the group."
        artVariant="organization"
        tone="blue"
        tags={[
          `Offices · ${officeCount}`,
          `Active · ${activeOfficeCount}`,
          `Departments · ${departmentCount}`,
          `Employees · ${activeEmployeeCount}`,
          `Assets · ${assetCount}`,
        ]}
        actions={
          <>
            <ExportMenu title="Organization offices" file="organization-offices" rows={[["Office Name", "Unique Code", "Office Type", "Location", "Manager", "Status", "Designations", "Departments", "Active employees"], ...list.map((c) => [c.name, c.code, c.type, c.location, c.manager, c.status, companyDesignations(db.companies, c.id).length, db.departments.filter((d) => d.companyId === c.id).length, db.employees.filter((e) => e.companyId === c.id && e.status === "Active").length])]} />
            <button className={btnPrimary} disabled={!allowed} onClick={() => openOfficeForm()}><Plus size={16} /> Add Office</button>
          </>
        }
      />
      {!allowed && <Notice tone="amber">Your role can view organization data but cannot change it.</Notice>}

      <div className="grid gap-4 sm:grid-cols-3">
        <Stat title="Organizations" value={db.companies.length} detail={`${db.companies.filter((c) => c.status === "Active").length} active`} tone="blue" icon={<Building2 size={18} />} />
        <Stat title="Offices" value={db.companies.length} detail="Registered office locations" tone="violet" icon={<MapPin size={18} />} />
        <Stat title="Departments" value={db.departments.length} detail={`${db.employees.filter((e) => e.status === "Active").length} active employees (live)`} tone="amber" icon={<Layers3 size={18} />} />
      </div>

      {show && (
        <DialogCard title={editing ? "Edit Office" : "Add Office"} onClose={() => setShow(false)}>
          <form onSubmit={saveCompany} className="space-y-4">
            <ImageUpload label="Office Logo" value={f.logo} onChange={(v) => setF({ ...f, logo: v })} compact />
            <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
              <Field label="Office Name *">
                {editing ? (
                  <input required maxLength={120} aria-label="Office Name" className={inputCls} {...bind(f, setF, "name")} />
                ) : (
                  <>
                    <select required aria-label="Office Name" className={inputCls} value={nameChoice} onChange={(e) => pickCompany(e.target.value)}>
                      <option value="">Select company</option>
                      {names.map((n) => <option key={n} value={n}>{n}</option>)}
                      <option value="__new">+ Add new company…</option>
                    </select>
                    {nameChoice === "__new" && (
                      <input autoFocus required maxLength={120} aria-label="New company name" placeholder="Write the new company name" className={`${inputCls} mt-2`} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
                    )}
                  </>
                )}
              </Field>
              <Field label="Unique Code *"><input required maxLength={20} className={inputCls} value={f.code} onChange={(e) => setF({ ...f, code: e.target.value.toUpperCase() })} /></Field>
              <Field label="Office Type">
                <select
                  aria-label="Office Type"
                  className={inputCls}
                  value={newType ? "__new" : f.type}
                  onChange={(e) => {
                    if (e.target.value === "__new") { setNewType(true); setF({ ...f, type: "" }); }
                    else { setNewType(false); setF({ ...f, type: e.target.value }); }
                  }}
                >
                  {!officeTypes.some((t) => t === f.type) && !newType && f.type && <option value={f.type}>{f.type}</option>}
                  {officeTypes.map((t) => <option key={t} value={t}>{t}</option>)}
                  <option value="__new">+ Add new type…</option>
                </select>
                {newType && (
                  <input
                    autoFocus
                    required
                    maxLength={60}
                    aria-label="New office type"
                    placeholder="Write the new office type"
                    className={`${inputCls} mt-2`}
                    value={f.type}
                    onChange={(e) => setF({ ...f, type: e.target.value })}
                  />
                )}
              </Field>
              <Field label="Location"><input className={inputCls} {...bind(f, setF, "location")} /></Field>
              <Field label="Office Manager"><input className={inputCls} {...bind(f, setF, "manager")} /></Field>
              <Field label="Phone"><input className={inputCls} {...bind(f, setF, "phone")} /></Field>
              <Field label="Email"><input type="email" className={inputCls} {...bind(f, setF, "email")} /></Field>
              <Field label="Status"><select className={inputCls} {...bind(f, setF, "status")}><option>Active</option><option>Inactive</option></select></Field>
              <Field label="Full Address" className="sm:col-span-2 xl:col-span-3"><textarea rows={2} className={inputCls} {...bind(f, setF, "address")} /></Field>
              {(editing || nameChoice) && (
                <div className="sm:col-span-2 xl:col-span-3">
                  {formDesignations.length > 0 && (
                    <div className="mb-3">
                      <p className="mb-1.5 text-sm font-medium text-slate-700">Designations at this company ({formDesignations.length})</p>
                      <div className="flex flex-wrap gap-1.5" data-testid="company-designations">{formDesignations.map((x) => <Badge key={x}>{x}</Badge>)}</div>
                    </div>
                  )}
                  <Field label={nameChoice === "__new" ? "Designations * (one per line)" : "Add designations (optional, one per line)"}>
                    <textarea aria-label={nameChoice === "__new" ? "Designations" : "Add designations"} rows={3} className={inputCls} value={designationText} onChange={(e) => setDesignationText(e.target.value)} placeholder={"e.g. Manager\nAccounts Officer"} />
                  </Field>
                </div>
              )}
            </div>
            <div className="flex gap-2"><button className={btnPrimary} type="submit">{editing ? "Save Changes" : "Create Office"}</button><button type="button" className={btnGhost} onClick={() => setShow(false)}>Cancel</button></div>
          </form>
        </DialogCard>
      )}

      <Card>
        <div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <LabeledSearchBox value={q} onChange={setQ} placeholder="Search office, code, department..." label="Search offices" />
          <select aria-label="Filter offices by office type" className={inputCls} value={office} onChange={(e) => setOffice(e.target.value)}><option value="All">All office types</option>{[...new Set(db.companies.map((c) => c.type).filter(Boolean))].map((o) => <option key={o}>{o}</option>)}</select>
          <select aria-label="Filter offices by status" className={inputCls} value={status} onChange={(e) => setStatus(e.target.value)}><option value="All">All statuses</option><option>Active</option><option>Inactive</option></select>
        </div>
        {list.length === 0 && (
          <div className="rc-card rounded-2xl border border-dashed border-slate-200 bg-slate-50">
            <Empty text="No offices match the filters." tone="blue" />
          </div>
        )}
        <div className="divide-y divide-slate-100">
          {list.map((c) => {
            const deps = db.departments.filter((d) => d.companyId === c.id);
            const isOpen = open.includes(c.id);
            return (
              <article key={c.id} className={`py-4 ${fadeIn}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <button className="flex min-w-0 flex-1 items-start gap-3 text-left" onClick={() => setOpen(isOpen ? open.filter((x) => x !== c.id) : [...open, c.id])}>
                    <Img src={c.logo} alt={c.name} className="h-12 w-12" />
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2"><h3 className="font-semibold text-slate-900">{c.name}</h3><Badge>{c.status}</Badge><Badge>{c.type || "Office"}</Badge></div>
                      <p className="mt-1 text-xs text-slate-500">{c.code} · {c.type} · {c.location || "Location not set"}</p>
                      <p className="mt-1 text-xs text-slate-500">{companyDesignations(db.companies, c.id).length} designations · {deps.length} departments · {db.employees.filter((e) => e.companyId === c.id && e.status === "Active").length} active employees</p>
                    </div>
                    {isOpen ? <ChevronUp size={18} className="mt-1 text-slate-400" /> : <ChevronDown size={18} className="mt-1 text-slate-400" />}
                  </button>
                  <div className="flex gap-2">
                    <button className={btnGhost} disabled={!allowed} onClick={() => openOfficeForm(c)}>Edit</button>
                    <button className={btnGhost} disabled={!allowed} onClick={() => toggleCompany(c)}><Power size={14} />{c.status === "Active" ? "Deactivate" : "Reactivate"}</button>
                  </div>
                </div>

                {isOpen && (
                  <div className={`mt-4 rounded-xl bg-slate-50 p-4 ${fadeIn}`}>
                    <div className="mb-4">
                      <h4 className="mb-2 text-sm font-bold text-slate-800">Designations</h4>
                      {companyDesignations(db.companies, c.id).length === 0
                        ? <p className="text-xs text-slate-500">No designations yet. Use Edit to add them.</p>
                        : <div className="flex flex-wrap gap-1.5">{companyDesignations(db.companies, c.id).map((x) => <Badge key={x}>{x}</Badge>)}</div>}
                    </div>
                    <div className="mb-3 flex items-center justify-between">
                      <h4 className="text-sm font-bold text-slate-800">Departments</h4>
                      <button className={btnGhost} disabled={!allowed || c.status === "Inactive"} onClick={() => setDept({ companyId: c.id, id: null, code: "", name: "", head: "" })}><Plus size={14} /> Add Department</button>
                    </div>
                    {dept?.companyId === c.id && (
                      <form onSubmit={saveDept} className="rc-card mb-3 grid gap-3 rounded-xl border border-[#BFDBFE] bg-white p-4 sm:grid-cols-2 xl:grid-cols-4">
                        <Field label="Name *"><input required autoFocus className={inputCls} value={dept.name} onChange={(e) => setDept({ ...dept, name: e.target.value })} /></Field>
                        <Field label="Code"><input className={inputCls} value={dept.code} onChange={(e) => setDept({ ...dept, code: e.target.value.toUpperCase() })} /></Field>
                        <Field label="Head"><input className={inputCls} value={dept.head} onChange={(e) => setDept({ ...dept, head: e.target.value })} /></Field>
                        <div className="flex items-end gap-2"><button className={btnPrimary} type="submit">Save</button><button type="button" className={btnGhost} onClick={() => setDept(null)}>Cancel</button></div>
                      </form>
                    )}
                    {deps.length === 0 ? (
                      <div className="rc-card rounded-2xl border border-dashed border-slate-200 bg-slate-50">
                        <Empty text="No departments yet." tone="violet" />
                      </div>
                    ) : (
                      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                        {deps.map((d) => (
                          <div key={d.id} className="rc-card rounded-xl border border-slate-200 bg-white p-4 transition hover:shadow-sm">
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-start gap-2">
                                <span className="rc-stat-icon" data-tone="violet"><Layers3 size={16} /></span>
                                <div>
                                  <p className="text-sm font-semibold text-slate-800">{d.name}</p>
                                  <p className="text-xs text-slate-500">{d.code || "No code"} · Head: {d.head || "Not assigned"}</p>
                                  <p className="mt-1 text-xs text-slate-500">{db.employees.filter((e) => e.departmentId === d.id && e.status === "Active").length} employees</p>
                                </div>
                              </div>
                              <Badge>{d.status}</Badge>
                            </div>
                            <div className="mt-3 flex gap-2">
                              <button className={btnGhost} disabled={!allowed} onClick={() => setDept({ companyId: c.id, id: d.id, code: d.code, name: d.name, head: d.head })}>Edit</button>
                              <button className={btnGhost} disabled={!allowed} onClick={() => run((x) => ({ db: { ...x, departments: upd(x.departments, d.id, { status: d.status === "Active" ? "Inactive" : "Active" }) }, message: "Department status updated." }), { module: "Departments", action: "Change status", detail: d.name })}>{d.status === "Active" ? "Deactivate" : "Activate"}</button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      </Card>
    </div>
  );
}

/* =========================================================
   EMPLOYEES: profile, possession, history, transfer, clearance
========================================================= */

type EmpForm = Omit<Employee, "id" | "transfers" | "leftDate" | "clearanceNote">;
const blankEmp = (): EmpForm => ({
  empId: "", name: "", companyId: "", departmentId: "", designation: "", joiningDate: todayStr(), phone: "", email: "", photo: "", status: "Active",
});

function Employees({ ctx }: { ctx: Ctx }) {
  const { db, can, run, user } = ctx;
  const allowed = can("employee.manage");
  const [show, setShow] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [f, setF] = useState<EmpForm>(blankEmp);
  // Problems with Employee ID / phone / email, shown under each field.
  const [errors, setErrors] = useState<Partial<Record<EmployeeIdentityField, string>>>({});
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [companyFilter, setCompanyFilter] = useState("All");
  const [sel, setSel] = useState<string | null>(null);

  const activeEmployeeCount = db.employees.filter((e) => e.status === "Active").length;
  const itemsIssued = db.issues.reduce((sum, i) => sum + i.lines.reduce((n, l) => n + l.qty, 0), 0);
  const pendingAcknowledgement = db.issues.filter((i) => i.status === "Awaiting Acknowledgement").length;

  const IDENTITY_LABELS: Record<EmployeeIdentityField, string> = { empId: "Employee ID", phone: "Phone", email: "Email" };

  /** Employee ID / phone / email input with its own error message underneath. */
  function identityField(key: EmployeeIdentityField, label: string, placeholder: string, inputMode?: "tel" | "email") {
    const error = errors[key];
    return (
      <div>
        <label htmlFor={`emp-field-${key}`} className="mb-1.5 block text-sm font-medium text-slate-700">{label}</label>
        <input
          id={`emp-field-${key}`}
          required={key === "empId"}
          inputMode={inputMode}
          autoComplete="off"
          aria-invalid={Boolean(error)}
          aria-describedby={error ? `emp-field-${key}-error` : undefined}
          className={`${inputCls} ${error ? "rc-input-invalid" : ""}`}
          placeholder={placeholder}
          value={f[key]}
          onChange={(e) => {
            setF({ ...f, [key]: e.target.value });
            if (error) setErrors((prev) => ({ ...prev, [key]: undefined }));
          }}
        />
        {error && <p id={`emp-field-${key}-error`} role="alert" className="mt-1 text-xs font-medium text-[#DC2626]">{error}</p>}
      </div>
    );
  }

  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // Check ID, phone and email first so every problem is shown under its own field.
    const found = employeeIdentityErrors(db.employees, f, editing);
    const bad = (["empId", "phone", "email"] as const).filter((k) => found[k]);
    if (bad.length) {
      setErrors(found);
      ctx.notify(`Please fix ${bad.map((k) => IDENTITY_LABELS[k]).join(", ")}: see the message under ${bad.length === 1 ? "that field" : "each field"}.`, "error");
      document.getElementById(`emp-field-${bad[0]}`)?.focus();
      return;
    }
    setErrors({});
    const ok = run(
      (d) => {
        const empId = f.empId.trim().toUpperCase();
        if (!empId || !f.name.trim()) return fail(d, "Employee ID and name are required.");
        if (!f.companyId) return fail(d, "Select a company.");
        // Re-checked against the latest data in case another user saved meanwhile.
        const latest = employeeIdentityErrors(d.employees, f, editing);
        const firstProblem = latest.empId ?? latest.phone ?? latest.email;
        if (firstProblem) return fail(d, firstProblem);
        // The designation must come from the chosen company's list (checked on the server too).
        const designation = cleanText(f.designation);
        if (designation && !designationBelongs(d.companies, f.companyId, designation)) {
          return fail(d, `"${designation}" is not a designation at ${d.companies.find((c) => c.id === f.companyId)?.name ?? "this company"}. Choose a valid designation from the list.`);
        }
        // Department is no longer set from the employee form; any value saved earlier is kept as it was.
        const before = editing ? d.employees.find((x) => x.id === editing) : undefined;
        const data = { ...f, departmentId: before?.departmentId ?? "", designation, empId, name: f.name.trim(), phone: f.phone.trim(), email: f.email.trim().toLowerCase() };
        if (editing) return { db: { ...d, employees: upd(d.employees, editing, data) }, message: "Employee updated." };
        const emp: Employee = { id: makeId("e"), ...data, leftDate: "", clearanceNote: "", transfers: [] };
        return { db: { ...d, employees: [...d.employees, emp] }, message: "Employee added." };
      },
      { module: "Employees", action: editing ? "Update employee" : "Create employee", detail: f.empId }
    );
    if (ok) { setShow(false); setEditing(null); setF(blankEmp()); }
  }

  const list = db.employees.filter(
    (x) =>
      (statusFilter === "All" || x.status === statusFilter) &&
      (companyFilter === "All" || x.companyId === companyFilter) &&
      `${x.empId} ${x.name} ${x.designation} ${db.companies.find((c) => c.id === x.companyId)?.name ?? ""}`.toLowerCase().includes(q.toLowerCase())
  );
  const selected = db.employees.find((x) => x.id === sel);

  // Opening an employee shows a dedicated page. A history entry lets the
  // browser's Back button return to the directory.
  useEffect(() => {
    const onPop = (e: PopStateEvent) => setSel((e.state as { rcEmployee?: string } | null)?.rcEmployee ?? null);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  function openEmployee(id: string) {
    setSel(id);
    try { window.history.pushState({ rcEmployee: id }, ""); } catch { /* history unavailable: Back button only */ }
    window.scrollTo({ top: 0 });
  }
  function closeEmployee() {
    if ((window.history.state as { rcEmployee?: string } | null)?.rcEmployee) window.history.back();
    else setSel(null);
    window.scrollTo({ top: 0 });
  }
  function startEdit(x: Employee) {
    setEditing(x.id);
    setF({ empId: x.empId, name: x.name, companyId: x.companyId, departmentId: x.departmentId, designation: x.designation, joiningDate: x.joiningDate, phone: x.phone, email: x.email, photo: x.photo, status: x.status });
    setErrors({});
    setShow(true);
  }

  return (
    <div data-rc-module="employees" className="min-w-0 space-y-6">
      {selected ? (
        <EmployeeDetail
          key={selected.id}
          ctx={ctx}
          emp={selected}
          allowed={allowed}
          actor={user.name}
          onBack={closeEmployee}
          onEdit={() => startEdit(selected)}
        />
      ) : (
      <>
      <ModuleHero
        eyebrow="People workspace · directory & custody"
        title="Employees"
        description="The live directory of the team, what has been issued, and what still needs sign-off."
        artVariant="employees"
        tone="violet"
        tags={[
          `Active · ${activeEmployeeCount}`,
          `Issued · ${itemsIssued}`,
          `Pending ack · ${pendingAcknowledgement}`,
        ]}
        actions={<button className={btnPrimary} disabled={!allowed} onClick={() => { setEditing(null); setF(blankEmp()); setErrors({}); setShow(true); }}><Plus size={16} /> Add Employee</button>}
      />
      {!allowed && <Notice tone="amber">Your role can view employees but cannot change them.</Notice>}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat title="Active Employees" value={db.employees.filter((e) => e.status === "Active").length} tone="violet" icon={<Users size={18} />} />
      </div>
      </>
      )}

      {show && (
        <DialogCard title={editing ? "Edit Employee" : "Add Employee"} onClose={() => setShow(false)}>
          <form onSubmit={save} className="space-y-4">
            <ImageUpload label="Employee Photo" value={f.photo} onChange={(v) => setF({ ...f, photo: v })} compact />
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {identityField("empId", "Employee ID *", "e.g. RC-0012")}
              <Field label="Name *"><input required className={inputCls} {...bind(f, setF, "name")} /></Field>
              <Field label="Company *">
                <select required aria-label="Company" className={inputCls} value={f.companyId} onChange={(e) => {
                  const companyId = e.target.value;
                  // A designation that does not exist at the new company is cleared.
                  setF({ ...f, companyId, designation: companyId && designationBelongs(db.companies, companyId, f.designation) ? f.designation : "" });
                }}>
                  <option value="">Select company</option>
                  {db.companies.filter((c) => c.status === "Active" || c.id === f.companyId).map((c) => <option key={c.id} value={c.id}>{officeOptionLabel(db.companies, c)}</option>)}
                </select>
              </Field>
              <Field label="Designation">
                {(() => {
                  const options = f.companyId ? companyDesignations(db.companies, f.companyId) : [];
                  const invalid = Boolean(f.designation) && !designationBelongs(db.companies, f.companyId, f.designation);
                  return (
                    <>
                      <select aria-label="Designation" className={`${inputCls} ${invalid ? "rc-input-invalid" : ""}`} disabled={!f.companyId} title={f.companyId ? undefined : "Select a company first"} value={f.designation} onChange={(e) => setF({ ...f, designation: e.target.value })}>
                        <option value="">{f.companyId ? "Select designation" : "Select a company first"}</option>
                        {invalid && <option value={f.designation}>{f.designation} (not valid here)</option>}
                        {options.map((x) => <option key={x} value={x}>{x}</option>)}
                      </select>
                      {invalid && <p role="alert" className="mt-1 text-xs font-medium text-[#DC2626]">&quot;{f.designation}&quot; is not a designation at this company. Choose a valid one from the list.</p>}
                      {f.companyId && options.length === 0 && <p className="mt-1 text-xs text-slate-500">This company has no designations yet. Add them in Organization → Edit office.</p>}
                    </>
                  );
                })()}
              </Field>
              <Field label="Joining Date"><input type="date" className={inputCls} {...bind(f, setF, "joiningDate")} /></Field>
              {identityField("phone", "Phone", "e.g. 01711-000000", "tel")}
              {identityField("email", "Email", "name@company.com", "email")}
              {editing && <Field label="Status"><select className={inputCls} {...bind(f, setF, "status")}><option>Active</option><option>Inactive</option></select></Field>}
            </div>
            <div className="flex gap-2"><button className={btnPrimary} type="submit">Save</button><button type="button" className={btnGhost} onClick={() => setShow(false)}>Cancel</button></div>
          </form>
        </DialogCard>
      )}

      {!selected && (
      <Card
        title={`Directory (${list.length})`}
        action={
          <div className="flex flex-wrap gap-2">
            <select aria-label="Filter employees by company" className={`${inputCls.replace("w-full", "w-auto")} min-w-[10rem]`} value={companyFilter} onChange={(e) => setCompanyFilter(e.target.value)}><option value="All">All companies</option>{db.companies.map((c) => <option key={c.id} value={c.id}>{officeOptionLabel(db.companies, c)}</option>)}</select>
            <select aria-label="Filter employees by status" className={`${inputCls.replace("w-full", "w-auto")} min-w-[8.5rem]`} value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}><option value="All">All statuses</option><option>Active</option><option>Inactive</option><option>Left</option></select>
            <LabeledSearchBox value={q} onChange={setQ} label="Search employees" placeholder="Search employees..." />
          </div>
        }
      >
        <Table heads={["Employee", "Company", "Designation", "Items held", "Status", "Actions"]} min={900} empty="No employees found.">
          {list.map((x) => {
            const held = employeePossession(db, x.id);
            const reusable = held.filter((r) => r.product?.itemType === "Reusable Asset").length + db.assets.filter((a) => a.employeeId === x.id && a.status === "Assigned").length;
            const waiting = db.issues.filter((i) => i.employeeId === x.id && i.status === "Awaiting Acknowledgement").length;
            return (
              <tr key={x.id} className={`transition hover:bg-slate-50 ${sel === x.id ? "bg-[#F8FBFF]" : ""}`}>
                <td className={td}><div className="flex items-center gap-3"><Img src={x.photo} alt={x.name} /><div><p className="font-semibold text-slate-900">{x.name}</p><p className="text-xs text-slate-500">{x.empId}</p></div></div></td>
                <td className={td}>{(() => { const c = db.companies.find((o) => o.id === x.companyId); return c ? officeOptionLabel(db.companies, c) : "—"; })()}</td>
                <td className={td}>{x.designation || "—"}</td>
                <td className={td}>{reusable} reusable{waiting > 0 && <p className="mt-1"><Badge>{`${waiting} awaiting ack`}</Badge></p>}</td>
                <td className={td}><Badge>{x.status}</Badge></td>
                <td className={td}>
                  <div className="flex gap-2">
                    <button className={btnPrimary} onClick={() => openEmployee(x.id)}><UserRound size={14} /> Open</button>
                    <button className={btnGhost} disabled={!allowed || x.status === "Left"} onClick={() => startEdit(x)}>Edit</button>
                  </div>
                </td>
              </tr>
            );
          })}
        </Table>
      </Card>
      )}
    </div>
  );
}

type DetailTab = "items" | "history" | "manage";

function EmployeeDetail({ ctx, emp, allowed, actor, onBack, onEdit }: { ctx: Ctx; emp: Employee; allowed: boolean; actor: string; onBack: () => void; onEdit: () => void }) {
  const { db, run, can } = ctx;
  const [tab, setTab] = useState<DetailTab>("items");
  const possession = employeePossession(db, emp.id);
  const assets = db.assets.filter((a) => a.employeeId === emp.id && a.status === "Assigned");
  const reusable = possession.filter((r) => r.product?.itemType === "Reusable Asset");
  const office = reusable.filter((r) => r.issue.usage !== "Personal");
  const personal = reusable.filter((r) => r.issue.usage === "Personal");
  const issues = db.issues.filter((i) => i.employeeId === emp.id && ["Awaiting Acknowledgement", "Completed", "Pending Approval"].includes(i.status));
  const waiting = issues.filter((i) => i.status === "Awaiting Acknowledgement");
  const blocking = reusable.length + assets.length;
  const [tf, setTf] = useState({ companyId: emp.companyId, designation: emp.designation, note: "" });
  const [override, setOverride] = useState("");

  const events = useMemo(() => {
    const ev: { date: string; label: string; detail: string }[] = [{ date: emp.joiningDate, label: "Joined", detail: emp.designation || "Employee" }];
    db.issues.filter((i) => i.employeeId === emp.id).forEach((i) => {
      ev.push({ date: i.date, label: `Issued ${i.no}`, detail: `${i.lines.map((l) => `${l.qty} × ${pname(db, l.productId)}`).join(", ")} · ${i.usage} · ${i.status}${i.issuedBy ? ` · issued by ${i.issuedBy}` : ""}` });
      if (i.ackAt) ev.push({ date: i.ackAt.slice(0, 10), label: `Acknowledged ${i.no}`, detail: "Employee confirmed receipt" });
    });
    db.returns.filter((r) => r.employeeId === emp.id).forEach((r) => ev.push({ date: r.date, label: `Return ${r.no}`, detail: `${r.lines.map((l) => `${l.qty} × ${pname(db, l.productId)} [${l.condition}]`).join(", ")} · ${r.status}` }));
    db.damages.filter((x) => x.employeeId === emp.id).forEach((x) => ev.push({ date: x.date, label: `${x.kind} recorded`, detail: `${x.qty} × ${pname(db, x.productId)} (${money(x.value)})` }));
    db.assets.forEach((a) => a.history.filter((h) => h.employeeId === emp.id).forEach((h) => ev.push({ date: h.date, label: `Asset ${a.tag}: ${h.action}`, detail: `${a.name}${h.note ? ` · ${h.note}` : ""}` })));
    const place = (companyId: string, deptId: string) => deptId ? deptName(db, deptId) : db.companies.find((c) => c.id === companyId)?.name ?? "—";
    emp.transfers.forEach((t) => ev.push({ date: t.date, label: "Transferred", detail: `${place(t.fromCompanyId, t.fromDeptId)} → ${place(t.toCompanyId, t.toDeptId)}${t.note ? ` · ${t.note}` : ""}` }));
    if (emp.leftDate) ev.push({ date: emp.leftDate, label: "Left the company", detail: emp.clearanceNote });
    return ev.sort((a, b) => b.date.localeCompare(a.date));
  }, [db, emp]);

  const totalLoss = db.damages.filter((x) => x.employeeId === emp.id).reduce((s, x) => s + x.value, 0);

  function transfer(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    run(
      (d) => {
        if (!tf.companyId) return fail(d, "Select the new company.");
        if (tf.companyId === emp.companyId) return fail(d, "Choose a different company.");
        if (tf.designation && !designationBelongs(d.companies, tf.companyId, tf.designation)) return fail(d, "Choose a designation that exists at the new company.");
        // The old department belongs to the old company; the transfer record keeps it.
        const t = { date: todayStr(), fromCompanyId: emp.companyId, fromDeptId: emp.departmentId, toCompanyId: tf.companyId, toDeptId: "", by: actor, note: tf.note.trim() };
        return { db: { ...d, employees: upd(d.employees, emp.id, { companyId: tf.companyId, departmentId: "", designation: tf.designation, transfers: [...emp.transfers, t] }) }, message: "Transfer recorded." };
      },
      { module: "Employees", action: "Transfer", detail: emp.empId }
    );
  }

  function clear() {
    const consequence = blocking > 0
      ? `${blocking} outstanding item(s) held by ${emp.name} will be recorded as employee loss (consumables written off and tagged assets marked lost), and their status becomes Left.`
      : `${emp.name} will be marked as Left and their item history will be closed.`;
    if (!window.confirm(`Complete clearance for ${emp.name}? ${consequence} This cannot be undone.`)) return;
    run(
      (d) => {
        if (blocking > 0 && !override.trim()) return fail(d, "Return all items first, or enter a reason to clear with recorded liability.");
        if (blocking > 0 && !can("approve")) return fail(d, "Only an approver can clear an employee who still holds items.");
        const note = blocking > 0 ? `Cleared with outstanding items. Reason: ${override.trim()}` : "Cleared. No outstanding items.";
        const cleared = clearEmployeeLiability(d, { employeeId: emp.id, reason: override.trim() || note, by: actor });
        return { db: { ...cleared, employees: upd(cleared.employees, emp.id, { status: "Left", leftDate: todayStr(), clearanceNote: note }) }, message: "Clearance completed." };
      },
      { module: "Employees", action: "Clearance", detail: emp.empId }
    );
  }

  function printClearance() {
    const rows = [
      ...reusable.map((r) => `<tr><td>${esc(r.product?.name ?? "")}</td><td>${esc(r.issue.no)}</td><td>${r.open}</td><td>${esc(r.issue.usage)}</td></tr>`),
      ...assets.map((a) => `<tr><td>${esc(a.name)} (Asset Code ${esc(a.serial || "not set")} · ${esc(a.tag)})</td><td>Asset</td><td>1</td><td>Office</td></tr>`),
    ].join("") || `<tr><td colspan="4">No outstanding items</td></tr>`;
    const w = window.open("", "_blank");
    if (!w) return;
    w.document.write(`<!doctype html><html><head><title>Clearance ${esc(emp.empId)}</title><style>
      body{font-family:Arial,sans-serif;padding:32px;color:#0f172a}table{width:100%;border-collapse:collapse;margin-top:16px}
      td,th{border:1px solid #cbd5e1;padding:8px;font-size:13px;text-align:left}.sign{display:flex;justify-content:space-between;margin-top:72px;font-size:12px}
      .sign div{border-top:1px solid #0f172a;padding-top:6px;width:30%;text-align:center}</style></head><body>
      <h1 style="margin:0">Employee Clearance Form</h1>
      <p>${esc(emp.name)} (${esc(emp.empId)}) · ${esc(db.companies.find((c) => c.id === emp.companyId)?.name ?? "")} · ${esc(emp.designation)}</p>
      <p>Date: ${todayStr()}</p>
      <table><thead><tr><th>Item to return</th><th>Reference</th><th>Qty</th><th>Use</th></tr></thead><tbody>${rows}</tbody></table>
      <div class="sign"><div>Employee</div><div>Store / Admin</div><div>Approved by</div></div></body></html>`);
    w.document.close();
    w.focus();
    w.print();
  }

  const itemTable = (rows: typeof reusable, empty: string) => (
    <Table heads={["Item", "Reference", "Qty held", "Acknowledgement"]} min={480} empty={empty}>
      {rows.map((r) => (
        <tr key={`${r.issue.id}-${r.idx}`}>
          <td className={td}>{r.product?.name}</td><td className={td}>{r.issue.no}</td><td className={td}>{r.open}</td>
          <td className={td}><Badge>{r.issue.status === "Completed" ? "Acknowledged" : "Pending"}</Badge></td>
        </tr>
      ))}
    </Table>
  );

  return (
    <div className={`space-y-4 ${fadeIn}`}>
      <nav aria-label="Breadcrumb" className="flex items-center gap-2 text-sm">
        <button type="button" className={btnGhost} onClick={onBack}><ArrowLeft size={15} /> All employees</button>
        <ChevronRight size={14} className="text-slate-400" aria-hidden="true" />
        <span className="truncate font-semibold text-slate-700" aria-current="page">{emp.name}</span>
      </nav>

      <Card>
        <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
          <Img src={emp.photo} alt={emp.name} className="h-24 w-24 shrink-0" preview />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">{emp.name}</h1>
              <Badge>{emp.status}</Badge>
            </div>
            <p className="mt-1 text-sm text-slate-500">{emp.empId} · {emp.designation || "No designation"}</p>
            <dl className="mt-4 grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2 xl:grid-cols-3">
              {[
                { icon: Building2, label: "Company", value: db.companies.find((c) => c.id === emp.companyId)?.name || "—" },
                { icon: CalendarDays, label: emp.leftDate ? "Joined · left" : "Joined", value: emp.leftDate ? `${emp.joiningDate} · ${emp.leftDate}` : emp.joiningDate || "—" },
                { icon: Phone, label: "Phone", value: emp.phone || "—" },
                { icon: Mail, label: "Email", value: emp.email || "—" },
              ].map(({ icon: Icon, label, value }) => (
                <div key={label} className="flex min-w-0 items-start gap-2">
                  <Icon size={15} className="mt-0.5 shrink-0 text-slate-400" aria-hidden="true" />
                  <div className="min-w-0"><dt className="text-xs text-slate-500">{label}</dt><dd className="font-medium break-words text-slate-800">{value}</dd></div>
                </div>
              ))}
            </dl>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2">
            <button type="button" className={btnGhost} disabled={!allowed || emp.status === "Left"} onClick={onEdit}><Pencil size={15} /> Edit</button>
            <ExportMenu title={`Employee history ${emp.empId} ${emp.name}`} file={`employee-${emp.empId}`} rows={[["Date", "Type", "Detail"], ...events.map((x) => [x.date, x.label, x.detail])]} />
          </div>
        </div>
        <div className="mt-5 grid gap-3 border-t border-slate-100 pt-5 sm:grid-cols-2 xl:grid-cols-4">
          <Stat title="Reusable items held" value={reusable.length + assets.length} tone="violet" icon={<Package size={18} />} />
          <Stat title="Awaiting acknowledgement" value={waiting.length} tone="amber" icon={<ClipboardCheck size={18} />} />
          <Stat title="Total issues" value={issues.length} tone="violet" icon={<History size={18} />} />
          <Stat title="Damage / loss cost" value={totalLoss} format={money} tone="rose" icon={<AlertTriangle size={18} />} />
        </div>
      </Card>

      {waiting.length > 0 && (
        <Notice tone="amber">
          {waiting.length} issue(s) were recorded for this employee but are not acknowledged yet ({waiting.map((w) => w.no).join(", ")}). Ask the employee to confirm receipt in Inventory → Distribution.
        </Notice>
      )}

      <Tabs
        tabs={[
          { id: "items" as DetailTab, label: "Items in possession", icon: Package },
          { id: "history" as DetailTab, label: "Lifetime history", icon: History },
          { id: "manage" as DetailTab, label: "Transfer & clearance", icon: ArrowLeftRight },
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === "items" && (
        <Card>
          <div className="grid gap-6 xl:grid-cols-2">
            <div><h3 className="mb-2 text-sm font-bold text-slate-800">Office-use items</h3>{itemTable(office, "No office-use assets.")}</div>
            <div><h3 className="mb-2 text-sm font-bold text-slate-800">Personal items</h3>{itemTable(personal, "No personal items.")}</div>
          </div>
          <h3 className="mb-2 mt-6 text-sm font-bold text-slate-800">Tagged assets assigned</h3>
          <Table heads={["Asset Code", "Asset", "Asset ID", "Since"]} min={480} empty="No tagged assets assigned.">
            {assets.map((a) => (<tr key={a.id}><td className={td}>{a.serial || "—"}</td><td className={td}>{a.name}</td><td className={td}>{a.tag}</td><td className={td}>{a.history[a.history.length - 1]?.date}</td></tr>))}
          </Table>
          <h3 className="mb-2 mt-6 text-sm font-bold text-slate-800">Issued and consumed items</h3>
          <Table heads={["Date", "Reference", "Product", "Type", "Use", "Issued", "Returned", "Lost", "Consumed / held", "Issued by", "Status"]} min={1100} empty="Nothing issued to this employee yet.">
            {issues.flatMap((i) =>
              i.lines.map((l, idx) => {
                const p = db.products.find((x) => x.id === l.productId);
                return (
                  <tr key={`${i.id}-${idx}`}>
                    <td className={td}>{i.date}</td><td className={td}>{i.no}</td><td className={td}>{p?.name}</td><td className={td}>{p?.itemType}</td><td className={td}>{i.usage}</td>
                    <td className={td}>{l.qty}</td><td className={td}>{l.returnedQty}</td><td className={td}>{l.lostQty}</td>
                    <td className={td}>{Math.max(0, l.qty - l.returnedQty - l.lostQty)}</td><td className={td}>{i.issuedBy || i.createdBy || "—"}</td><td className={td}><Badge>{i.status}</Badge></td>
                  </tr>
                );
              })
            )}
          </Table>
        </Card>
      )}

      {tab === "history" && (
        <Card title="Lifetime History" subtitle="Issues, acknowledgements, returns, damage, loss, assets and transfers.">
          <div className="relative space-y-4 border-l-2 border-slate-200 pl-5">
            {events.length === 0 && (
              <div className="rc-card rounded-2xl border border-dashed border-slate-200 bg-slate-50">
                <Empty text="No history." tone="violet" />
              </div>
            )}
            {events.map((x, i) => (
              <div key={i} className="relative">
                <span className="rc-timeline-dot absolute -left-[27px] top-1.5 h-3 w-3 rounded-full border-2 border-white bg-[#2563EB] ring-2 ring-[#BFDBFE]" />
                <p className="text-xs text-slate-500">{x.date}</p>
                <p className="text-sm font-semibold text-slate-800">{x.label}</p>
                <p className="text-sm text-slate-600">{x.detail}</p>
              </div>
            ))}
          </div>
        </Card>
      )}

      {tab === "manage" && (
        <div className="grid gap-6 xl:grid-cols-2">
          <Card title="Transfer to another company" subtitle="Items stay with the employee. Reassign tagged assets in the Asset Register if needed.">
            <fieldset disabled={!allowed || emp.status === "Left"} className="m-0 min-w-0 border-0 p-0">
              <form onSubmit={transfer} className="space-y-3">
                <Field label="New company"><select aria-label="New company" className={inputCls} value={tf.companyId} onChange={(e) => setTf({ ...tf, companyId: e.target.value, designation: designationBelongs(db.companies, e.target.value, tf.designation) ? tf.designation : "" })}>{db.companies.filter((c) => c.status === "Active" || c.id === tf.companyId).map((c) => <option key={c.id} value={c.id}>{officeOptionLabel(db.companies, c)}</option>)}</select></Field>
                <Field label="New designation"><select aria-label="New designation" className={inputCls} value={designationBelongs(db.companies, tf.companyId, tf.designation) ? tf.designation : ""} onChange={(e) => setTf({ ...tf, designation: e.target.value })}><option value="">Select designation</option>{companyDesignations(db.companies, tf.companyId).map((x) => <option key={x} value={x}>{x}</option>)}</select></Field>
                <Field label="Note"><input className={inputCls} value={tf.note} onChange={(e) => setTf({ ...tf, note: e.target.value })} /></Field>
                <button className={btnPrimary} type="submit">Record Transfer</button>
              </form>
            </fieldset>
          </Card>

          <Card title="Clearance (leaving the company)" subtitle="Shows what must be returned before the employee can leave.">
            {emp.status === "Left" ? (
              <Notice>Cleared on {emp.leftDate}. {emp.clearanceNote}</Notice>
            ) : (
              <div className="space-y-3">
                <div className={`rounded-xl p-3 text-sm ${blocking > 0 ? "bg-[#FFFBEB] text-[#B45309]" : "bg-[#ECFDF5] text-[#047857]"}`}>
                  {blocking > 0 ? `${reusable.length} reusable item line(s) and ${assets.length} tagged asset(s) are still outstanding.` : "No outstanding reusable items or assets."}
                  {waiting.length > 0 && " Some issues are still waiting for acknowledgement."}
                </div>
                {blocking > 0 && <Field label="Reason to clear with liability (approver only)"><input className={inputCls} value={override} onChange={(e) => setOverride(e.target.value)} /></Field>}
                <div className="flex flex-wrap gap-2">
                  <button className={btnGhost} onClick={printClearance}><Printer size={15} /> Print clearance form</button>
                  <button className={btnDanger} disabled={!allowed} onClick={clear}>Complete Clearance</button>
                </div>
              </div>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}

/* =========================================================
   ASSET MANAGEMENT — an editorial, product-led workspace.
   Dedicated design language; no other module inherits these surfaces.
   ========================================================= */

// Acquisition (vendor, purchase date, cost) is optional: many assets are already in the office.
const blankAsset = {
  name: "", category: "IT Equipment", serial: "", vendorId: "", companyId: "", purchaseDate: "", warrantyUntil: "", cost: "", condition: "New", notes: "", image: "",
  quantity: "1", codes: [""] as string[],
};
const ASSET_STATUSES: AssetStatus[] = ["In Store", "Assigned", "Under Repair", "Disposed", "Lost"];
const ASSET_CONDITIONS = ["New", "Good", "Fair", "Poor", "Damaged"] as const;
const DEFAULT_ASSET_CATEGORIES = ["IT Equipment", "Furniture", "Electronics", "Office Equipment", "Appliance", "Vehicle"];
type AssetTab = "register" | "reports";
type AssetActionMode = "assign" | "transfer" | "return" | "verify" | "condition" | "found" | "delete" | null;
type ThumbAsset = { image?: string | null; category?: string | null; name?: string | null };

function statusPillClass(status: AssetStatus) {
  if (status === "Assigned") return "bg-[#E7F5EF] text-[#0B6B52] ring-[#BFE4D5]";
  if (status === "In Store") return "bg-[#E8F0FA] text-[#315D92] ring-[#C9DAF0]";
  if (status === "Under Repair") return "bg-[#FBF1DF] text-[#96621D] ring-[#EFD8AC]";
  if (status === "Disposed" || status === "Lost") return "bg-[#FBEAEA] text-[#9E3535] ring-[#EFC7C7]";
  return "bg-slate-100 text-slate-600 ring-slate-200";
}

function AssetStatusPill({ status }: { status: AssetStatus }) {
  return (
    <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-[11px] font-semibold ring-1 ring-inset ${statusPillClass(status)}`}>
      <span className="h-1.5 w-1.5 rounded-full bg-current opacity-75" />{status}
    </span>
  );
}

function AssetConditionPill({ condition }: { condition: string }) {
  const cls = /damaged|poor/i.test(condition)
    ? "text-[#9E3535]"
    : /fair/i.test(condition)
      ? "text-[#8A6322]"
      : "text-[#0B6B52]";
  return <span className={`inline-flex items-center gap-1.5 text-[11px] font-semibold ${cls}`}><span className="h-1.5 w-1.5 rounded-full bg-current" />{condition || "Unrecorded"}</span>;
}

function AssetThumb({ asset, className = "h-14 w-16", preview = false }: { asset: ThumbAsset; className?: string; preview?: boolean }) {
  if (asset.image) {
    return <Img src={asset.image} alt={asset.name ?? "Asset"} preview={preview} className={`${className} rc-asset-photo`} />;
  }
  return (
    <div className={`rc-asset-art-shell ${className}`} data-kind={assetVisualKind(`${asset.category ?? ""} ${asset.name ?? ""}`)}>
      <AssetCategoryArt category={asset.category} name={asset.name} className="h-full w-full" />
    </div>
  );
}
function AssetMeta({ label, value, icon }: { label: string; value: ReactNode; icon?: ReactNode }) {
  return (
    <div className="rc-asset-meta min-w-0">
      <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.12em] text-[#8694A6]">{icon}{label}</p>
      <p className="mt-1.5 break-words text-[13px] font-semibold text-[#223246]">{value || "—"}</p>
    </div>
  );
}

function AssetTimeline({ history }: { history: AssetHistoryEntry[] }) {
  if (history.length === 0) {
    return (
      <div className="rc-asset-empty rounded-2xl px-4 py-8 text-center">
        <History size={20} className="mx-auto text-[#9AA8B8]" />
        <p className="mt-2 text-sm font-medium text-[#41506A]">No lifecycle events recorded yet.</p>
        <p className="mt-1 text-xs text-[#8694A6]">Actions on this asset will appear here in order.</p>
      </div>
    );
  }
  return (
    <div className="rc-asset-timeline space-y-4 py-1">
      {[...history].reverse().map((h, i) => {
        const alert = h.discrepancy === true || /lost|disposed|damage/i.test(h.action);
        const route = h.fromHolder && h.toHolder ? `${h.fromHolder} → ${h.toHolder}` : "";
        return (
          <div key={`${h.date}-${i}`} className="rc-asset-timeline-item" data-alert={alert ? "true" : "false"}>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <p className="text-[13px] font-semibold text-[#223246]">{h.action}</p>
              <p className="text-[11px] text-[#8694A6]">{h.date}</p>
            </div>
            <p className="mt-1 text-xs leading-5 text-[#5D6B80]">{route || h.note || "—"}</p>
            {route && h.note && h.note !== route && <p className="mt-1 text-xs leading-5 text-[#8694A6]">{h.note}</p>}
            <p className="mt-1 text-[11px] text-[#8694A6]">By {h.by || "—"}{h.condition ? ` · Condition: ${h.condition}` : ""}</p>
          </div>
        );
      })}
    </div>
  );
}

function AssetDrawer({ title, subtitle, onClose, children }: {
  title: string; subtitle: string; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const focusables = () => Array.from(ref.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []);
    focusables()[0]?.focus();
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") { ev.preventDefault(); onClose(); return; }
      if (ev.key !== "Tab") return;
      const items = focusables();
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (!ref.current?.contains(document.activeElement)) {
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
      previous?.focus?.();
    };
  }, [onClose]);
  return (
    <AssetPortal>
      <div className="fixed inset-0 z-[85] flex justify-end">
        <button aria-label="Close asset profile" className="rc-asset-overlay absolute inset-0 bg-[#0B1728]/45 backdrop-blur-[3px]" onClick={onClose} />
        <div ref={ref} role="dialog" aria-modal="true" aria-label={title} className="rc-asset-drawer relative flex h-full w-full flex-col overflow-hidden border-l border-[#E2E8F0] bg-[#FBFCFE] shadow-[-24px_0_60px_rgba(11,23,40,0.18)] sm:max-w-2xl">
          <div className="rc-asset-profile-header relative flex items-start justify-between gap-4 px-6 py-6 sm:px-8">
            <div className="min-w-0">
              <p className="rc-asset-eyebrow text-[#B98A48]">Asset profile / record</p>
              <h2 className="mt-2 truncate text-2xl font-semibold tracking-[-0.02em] text-white sm:text-[28px]">{title}</h2>
              <p className="rc-asset-tag mt-2 text-xs text-[#B8C7D9]">{subtitle}</p>
            </div>
            <button aria-label="Close asset profile" className="rc-asset-close" onClick={onClose}><X size={17} /></button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6 sm:px-8">{children}</div>
        </div>
      </div>
    </AssetPortal>
  );
}

function AssetOverview({ total, assigned, activeValue, discrepancyCount, statusCounts, onWatch }: {
  total: number;
  assigned: number;
  activeValue: number;
  discrepancyCount: number;
  statusCounts: Array<{ status: AssetStatus; count: number }>;
  onWatch: () => void;
}) {
  const barColors: Record<AssetStatus, string> = {
    "In Store": "#315D92",
    Assigned: "#0F766E",
    "Under Repair": "#C08A38",
    Disposed: "#9E3535",
    Lost: "#6B7280",
  };
  return (
    <section className="rc-asset-overview grid gap-3 lg:grid-cols-12" aria-label="Asset portfolio overview">
      <div className="rc-asset-overview-lead lg:col-span-4">
        <p className="rc-asset-eyebrow text-[#B98A48]">Portfolio at a glance</p>
        <div className="mt-4 flex items-end gap-3">
          <p className="rc-asset-big-number">{total}</p>
          <p className="pb-2 text-xs leading-5 text-[#9FB0C4]">registered<br />fixed assets</p>
        </div>
        <div className="mt-5 flex items-center gap-2 border-t border-white/10 pt-4 text-xs text-[#B8C7D9]">
          <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[#5EEAD4]/12 text-[#7DDCC8]"><UserRound size={14} /></span>
          <span><strong className="font-semibold text-white">{assigned}</strong> currently in custody</span>
        </div>
      </div>

      <div className="rc-asset-overview-panel lg:col-span-4">
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="rc-asset-eyebrow">Distribution</p>
            <h2 className="mt-1 text-sm font-semibold text-[#223246]">Lifecycle spread</h2>
          </div>
          <span className="text-[11px] font-medium text-[#8694A6]">{total} total</span>
        </div>
        <div className="rc-asset-distribution" role="img" aria-label={statusCounts.map((s) => `${s.status}: ${s.count}`).join(", ")}>
          {total === 0 ? <span className="h-full w-full rounded-full bg-[#E8EDF3]" /> : statusCounts.map((s) => s.count > 0 && (
            <span key={s.status} style={{ width: `${(s.count / total) * 100}%`, background: barColors[s.status] }} title={`${s.status}: ${s.count}`} />
          ))}
        </div>
        <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2">
          {statusCounts.map((s) => (
            <div key={s.status} className="flex items-center justify-between gap-2 text-[11px]">
              <span className="flex min-w-0 items-center gap-1.5 text-[#5D6B80]"><i className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: barColors[s.status] }} /><span className="truncate">{s.status}</span></span>
              <strong className="font-semibold text-[#223246]">{s.count}</strong>
            </div>
          ))}
        </div>
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:col-span-4 lg:grid-cols-1">
        <div className="rc-asset-overview-panel rc-asset-overview-compact">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="rc-asset-eyebrow">Book value in use</p>
              <p className="mt-2 break-words text-lg font-semibold tracking-tight text-[#223246]">{money(activeValue)}</p>
              <p className="mt-1 text-[11px] text-[#8694A6]">Excludes disposed and lost records</p>
            </div>
            <span className="rc-asset-mini-icon bg-[#F0E7D8] text-[#9A6B2C]"><Wallet size={15} /></span>
          </div>
        </div>
        <button type="button" onClick={onWatch} className="rc-asset-overview-panel rc-asset-overview-compact rc-asset-watch text-left">
          <div className="flex items-center justify-between gap-2">
            <div>
              <p className="rc-asset-eyebrow">Verification exceptions</p>
              <p className="mt-2 text-lg font-semibold tracking-tight text-[#223246]">{discrepancyCount} open</p>
              <p className="mt-1 text-[11px] text-[#8694A6]">Open the verification report →</p>
            </div>
            <span className={`rc-asset-mini-icon ${discrepancyCount ? "bg-[#FBE9E9] text-[#9E3535]" : "bg-[#E7F5EF] text-[#0B6B52]"}`}><ShieldCheck size={15} /></span>
          </div>
        </button>
      </div>
    </section>
  );
}

function AssetCategoryRail({ entries, value, onChange }: {
  entries: Array<{ label: string; count: number }>;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <nav className="rc-asset-category-rail flex gap-2 overflow-x-auto pb-1 xl:flex-col xl:overflow-visible xl:pb-0" aria-label="Asset categories">
      {[{ label: "All", count: entries.reduce((n, e) => n + e.count, 0) }, ...entries].map((entry) => (
        <button
          key={entry.label}
          type="button"
          aria-pressed={value === entry.label}
          onClick={() => onChange(entry.label)}
          className={`rc-asset-category-chip ${value === entry.label ? "is-active" : ""}`}
        >
          <AssetCategoryArt category={entry.label === "All" ? "General" : entry.label} name={entry.label === "All" ? "All assets" : entry.label} className="h-8 w-8 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-left">{entry.label === "All" ? "All assets" : entry.label}</span>
          <span className="rc-asset-chip-count">{entry.count}</span>
        </button>
      ))}
    </nav>
  );
}

function AssetRegisterDialog({ db, form, setForm, onClose, onSubmit, editing }: {
  db: Db;
  form: typeof blankAsset;
  setForm: Dispatch<SetStateAction<typeof blankAsset>>;
  onClose: () => void;
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  /** When set, the dialog edits this one unit instead of registering new ones. */
  editing?: Asset;
}) {
  const ref = useTrappedDialog(onClose);
  const qty = editing ? 1 : Math.max(1, Math.min(MAX_ASSETS_PER_REGISTRATION, Math.floor(Number(form.quantity)) || 1));
  const categories = Array.from(new Set([...DEFAULT_ASSET_CATEGORIES, ...db.assets.map((a) => a.category?.trim()).filter(Boolean)]));
  const offices = db.companies.filter((c) => c.status === "Active");
  const hint = (text: string) => <p className="mt-1 text-xs text-slate-500">{text}</p>;
  return (
    <AssetPortal>
      <div className="rc-asset-modal fixed inset-0 z-[88] flex items-center justify-center p-3 sm:p-6">
        <button type="button" aria-label="Close Register asset" className="rc-asset-overlay absolute inset-0 bg-[#0B1728]/48 backdrop-blur-[3px]" onClick={onClose} />
        <div ref={ref} role="dialog" aria-modal="true" aria-label="Register asset" className="rc-asset-modal-shell relative flex max-h-[calc(100vh-1.5rem)] w-full max-w-5xl flex-col overflow-hidden sm:max-h-[calc(100vh-3rem)]">
          <div className="rc-asset-modal-header flex items-start justify-between gap-4 px-6 py-5 sm:px-8">
            <div>
              <p className="rc-asset-eyebrow text-[#B98A48]">{editing ? `Edit ${editing.tag}` : "New fixed-asset record"}</p>
              <h2 className="mt-2 text-xl font-semibold tracking-[-0.02em] text-white sm:text-2xl">{editing ? "Edit asset" : `Register ${qty > 1 ? `${qty} assets` : "an asset"}`}</h2>
              <p className="mt-1 text-xs text-[#B8C7D9]">{editing ? "Correct any detail. The change is recorded in this unit's history." : "Each asset gets its own asset ID and the asset code you type."}</p>
            </div>
            <button type="button" aria-label="Close Register asset" className="rc-asset-close" onClick={onClose}><X size={17} /></button>
          </div>
          <form onSubmit={onSubmit} className="grid min-h-0 flex-1 lg:grid-cols-[1fr_272px]">
            <div className="rc-asset-form-body min-h-0 overflow-y-auto px-6 py-6 sm:px-8">
              <fieldset className="rc-asset-form-section">
                <legend><span className="rc-asset-section-index">01</span> Asset details</legend>
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <Field label="Asset Name *"><input required maxLength={120} className={inputCls} {...bind(form, setForm, "name")} placeholder="e.g. Laptop, Office Chair" /></Field>
                  <Field label="Category">
                    <input aria-label="Category" list="asset-categories" className={inputCls} {...bind(form, setForm, "category")} placeholder="Choose or type a new one" />
                    <datalist id="asset-categories">{categories.map((c) => <option key={c} value={c} />)}</datalist>
                    {hint("Pick an existing category or type a new one.")}
                  </Field>
                  <Field label="Office *">
                    <select aria-label="Office *" required className={inputCls} {...bind(form, setForm, "companyId")}>
                      <option value="">Select office</option>
                      {offices.map((c) => <option key={c.id} value={c.id}>{officeOptionLabel(db.companies, c)}</option>)}
                    </select>
                    {offices.length === 0 && hint("Add an office in Organization first.")}
                    {offices.length > 0 && hint("New companies are added in Organization → Add Office.")}
                  </Field>
                  <Field label="Condition"><select className={inputCls} {...bind(form, setForm, "condition")}>{ASSET_CONDITIONS.map((c) => <option key={c}>{c}</option>)}</select></Field>
                  {!editing && (
                    <Field label="Quantity">
                      <input aria-label="Quantity" type="number" min="1" max={MAX_ASSETS_PER_REGISTRATION} step="1" className={inputCls} {...bind(form, setForm, "quantity")} />
                      {hint(`How many identical items to register (up to ${MAX_ASSETS_PER_REGISTRATION}). Each is tracked separately.`)}
                    </Field>
                  )}
                </div>
              </fieldset>
              <fieldset className="rc-asset-form-section mt-7">
                <legend><span className="rc-asset-section-index">02</span> Asset code{qty > 1 ? "s" : ""}</legend>
                {editing ? (
                  <div className="mt-4 max-w-md">
                    <Field label="Asset Code *"><input required maxLength={80} aria-label="Asset Code" className={inputCls} {...bind(form, setForm, "serial")} placeholder="e.g. LAP-0001" /></Field>
                    {!editing.serial && hint("This older asset has no code yet. Enter one to save.")}
                  </div>
                ) : (
                  <div className="mt-4 space-y-2">
                    {qty > 1 && <p className="text-xs text-slate-500">One code per item. Type the first code and the next ones are suggested; you can change any of them.</p>}
                    <AssetCodeBoxes inputCls={inputCls} count={qty} codes={form.codes} onChange={(codes) => setForm((prev) => ({ ...prev, codes }))} usedCodes={db.assets.map((a) => a.serial)} />
                  </div>
                )}
              </fieldset>
              <fieldset className="rc-asset-form-section mt-7">
                <legend><span className="rc-asset-section-index">03</span> Acquisition <span className="font-normal text-slate-500">(optional)</span></legend>
                <p className="mt-2 text-xs text-slate-500">Leave empty if the asset is already in the office.</p>
                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                  <Field label="Vendor"><select className={inputCls} {...bind(form, setForm, "vendorId")}><option value="">None</option>{db.vendors.filter((v) => v.status === "Active" || v.id === editing?.vendorId).map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}</select></Field>
                  <Field label="Purchase Date"><input type="date" className={inputCls} {...bind(form, setForm, "purchaseDate")} /></Field>
                  <Field label="Value of 1 unit (BDT)">
                    <input aria-label="Value of 1 unit (BDT)" type="number" min="0" step="any" className={inputCls} {...bind(form, setForm, "cost")} placeholder="0" />
                    {qty > 1 && Number(form.cost) > 0 && hint(`Total for ${qty} units: ${money(Number(form.cost) * qty)}`)}
                  </Field>
                </div>
              </fieldset>
              <fieldset className="rc-asset-form-section mt-7">
                <legend><span className="rc-asset-section-index">04</span> Notes</legend>
                <div className="mt-4">
                  <Field label="Notes"><input className={inputCls} {...bind(form, setForm, "notes")} placeholder="Where this asset is normally kept" /></Field>
                </div>
              </fieldset>
            </div>
            <aside className="rc-asset-modal-aside flex flex-col gap-5 border-t border-[#E7EBF1] px-6 py-6 lg:border-l lg:border-t-0">
              <div>
                <p className="rc-asset-eyebrow">Record preview</p>
                <div className="mt-3"><AssetThumb asset={form} className="h-28 w-full" /></div>
                <p className="mt-3 truncate text-sm font-semibold text-[#223246]">{form.name || "Untitled asset"}</p>
                <p className="rc-asset-tag mt-1 text-[11px] text-[#8694A6]">{form.category || "Uncategorised"} · {form.condition}</p>
              </div>
              <div className="rc-asset-form-upload"><ImageUpload label="Asset Photo" value={form.image} onChange={(v) => setForm({ ...form, image: v })} compact /></div>
              <div className="mt-auto space-y-2 border-t border-[#E7EBF1] pt-5">
                <button className={`${btnPrimary} rc-asset-cta w-full`} type="submit">{editing ? <><Pencil size={16} /> Save changes</> : <><Plus size={16} /> Register{qty > 1 ? ` ${qty} assets` : ""}</>}</button>
                <button type="button" className={`${btnGhost} w-full`} onClick={onClose}>Cancel</button>
              </div>
            </aside>
          </form>
        </div>
      </div>
    </AssetPortal>
  );
}

function AssetReportStudio({ reportId, setReportId, report, exportMenu }: {
  reportId: AssetReportId;
  setReportId: (id: AssetReportId) => void;
  report: ReturnType<typeof assetReport>;
  exportMenu: ReactNode;
}) {
  return (
    <section className="rc-asset-report-studio" aria-label="Asset reports">
      <div className="rc-asset-report-rail">
        <div className="flex items-center gap-3 px-1 pb-5">
          <AssetReportMark />
          <div>
            <p className="rc-asset-eyebrow text-[#B98A48]">Report studio</p>
            <h2 className="mt-1 text-sm font-semibold text-[#E8F1F7]">Asset intelligence</h2>
          </div>
        </div>
        <p className="px-1 text-[10px] font-bold uppercase tracking-[0.14em] text-[#8CA1B4]">Choose a view</p>
        <div className="mt-3 space-y-1.5">
          {ASSET_REPORTS.map((r, i) => (
            <button key={r.id} type="button" aria-pressed={reportId === r.id} onClick={() => setReportId(r.id)} className={`rc-asset-report-option ${reportId === r.id ? "is-active" : ""}`}>
              <span className="rc-asset-report-index">{String(i + 1).padStart(2, "0")}</span>
              <span className="min-w-0 flex-1 truncate text-left">{r.label}</span>
              <ChevronRight size={14} className="opacity-60" />
            </button>
          ))}
        </div>
        <p className="mt-6 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-3 text-[11px] leading-5 text-[#9FB0C4]">Every figure is generated live from the current fixed-asset register. No separate reporting dataset is maintained.</p>
      </div>

      <div className="rc-asset-report-card">
        <div className="flex flex-col gap-4 border-b border-[#EAEEF3] px-5 py-5 sm:flex-row sm:items-start sm:justify-between sm:px-7">
          <div className="min-w-0">
            <p className="rc-asset-eyebrow">Live report</p>
            <h3 className="mt-2 text-xl font-semibold tracking-[-0.02em] text-[#223246] sm:text-2xl">{report.title}</h3>
            <p className="mt-1.5 max-w-xl text-xs leading-5 text-[#5D6B80]">{ASSET_REPORTS.find((r) => r.id === reportId)?.hint}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="asset-report-select">Asset report</label>
            <select id="asset-report-select" aria-label="Asset report" className="rc-asset-report-select" value={reportId} onChange={(e) => setReportId(e.target.value as AssetReportId)}>
              {ASSET_REPORTS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
            </select>
            {exportMenu}
          </div>
        </div>
        <div className="flex flex-wrap gap-2 px-5 py-4 sm:px-7">
          <span className="rc-asset-report-chip"><strong>{report.rows.length}</strong> rows</span>
          <span className="rc-asset-report-chip"><strong>{report.columns.length}</strong> fields</span>
          <span className="rc-asset-report-chip">Source · live register</span>
        </div>
        <div className="px-5 pb-6 sm:px-7">
          <Table heads={report.columns} min={760} empty="No data available for this report yet.">
            {report.rows.map((row, i) => (
              <tr key={i} className="rc-asset-row border-b border-[#EEF1F5]">
                {report.columns.map((col) => (
                  <td key={col} className={td}>
                    {col === "Cost" || col === "Value" || col === "Active Value" ? money(Number(row[col] ?? 0)) : String(row[col] ?? "—")}
                  </td>
                ))}
              </tr>
            ))}
          </Table>
        </div>
      </div>
    </section>
  );
}

function Assets({ ctx }: { ctx: Ctx }) {
  const { db, can, run, user } = ctx;
  const allowed = can("asset.manage");
  // Units deleted as mistakes are hidden everywhere in the register.
  const assets = useMemo(() => liveAssets(db.assets), [db.assets]);
  const [tab, setTab] = useState<AssetTab>("register");
  const [show, setShow] = useState(false);
  const [f, setF] = useState(blankAsset);
  const [q, setQ] = useState("");
  const [statusFilter, setStatusFilter] = useState("All");
  const [conditionFilter, setConditionFilter] = useState("All");
  const [categoryFilter, setCategoryFilter] = useState("All");
  const [detailId, setDetailId] = useState<string | null>(null);
  const [action, setAction] = useState<AssetActionMode>(null);
  const [target, setTarget] = useState("");
  const [personName, setPersonName] = useState("");
  // Unit being corrected in the register form (null = registering new units).
  const [editingId, setEditingId] = useState<string | null>(null);
  // Item-level correction / deletion (all units of an item at once).
  const [itemEdit, setItemEdit] = useState<{ item: AssetItem; name: string; category: string; cost: string; reason: string } | null>(null);
  const [note, setNote] = useState("");
  const [found, setFound] = useState(true);
  const [checkCondition, setCheckCondition] = useState("");
  const [returnCondition, setReturnCondition] = useState("Good");
  const [reportId, setReportId] = useState<AssetReportId>("register");

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    assets.forEach((a) => {
      const key = a.category?.trim() || "General";
      counts.set(key, (counts.get(key) ?? 0) + 1);
    });
    return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([label, count]) => ({ label, count }));
  }, [assets]);

  const list = useMemo(() => assets.filter((a) => {
    const matchesStatus = statusFilter === "All" || a.status === statusFilter;
    const matchesCondition = conditionFilter === "All" || a.condition === conditionFilter;
    const matchesCategory = categoryFilter === "All" || (a.category?.trim() || "General") === categoryFilter;
    const text = `${a.tag} ${a.name} ${a.serial} ${a.category} ${assetHolderLabel(db, a)}`.toLowerCase();
    return matchesStatus && matchesCondition && matchesCategory && text.includes(q.toLowerCase());
  }), [db, assets, q, statusFilter, conditionFilter, categoryFilter]);

  // Identical assets (same name + category) are shown as one item with counts.
  const items = useMemo(() => assetItems(assets), [assets]);
  const matchingIds = useMemo(() => new Set(list.map((a) => a.id)), [list]);
  const shownItems = items.filter((item) => item.units.some((u) => matchingIds.has(u.id)));
  // While searching or filtering, items open automatically and show only the matching units.
  const filtering = q.trim() !== "" || statusFilter !== "All" || conditionFilter !== "All";
  const [openItems, setOpenItems] = useState<Set<string>>(() => new Set());
  function toggleItem(key: string) {
    setOpenItems((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }
  /** "Assign 1": opens the assign panel on the next available unit (it can be changed there). */
  function assignNext(key: string) {
    const unit = availableUnits(assets, key)[0];
    if (unit) openAction("assign", unit);
  }

  const detail = assets.find((a) => a.id === detailId);
  const report = useMemo(() => assetReport(db, reportId), [db, reportId]);
  const activeValue = assets
    .filter((a) => a.status !== "Disposed" && a.status !== "Lost")
    .reduce((sum, a) => sum + a.cost, 0);
  const discrepancyCount = assets.filter((a) => a.discrepancy === true).length;
  const statusCounts = ASSET_STATUSES.map((status) => ({ status, count: assets.filter((a) => a.status === status).length }));

  function logAction(moduleAction: string, asset: Asset, fn: (d: Db) => { db: Db; error?: string; message?: string }) {
    const ok = run(fn, { module: "Assets", action: moduleAction, detail: asset.tag });
    if (ok) setAction(null);
    return ok;
  }

  /** Opens the register form; "Register more" pre-fills the item's name and category. */
  function openRegister(prefill?: { name: string; category: string }) {
    // With a single office there is nothing to choose.
    const offices = db.companies.filter((c) => c.status === "Active");
    setF({ ...blankAsset, ...(prefill ?? {}), companyId: offices.length === 1 ? offices[0].id : "" });
    setShow(true);
  }

  /** Opens the form pre-filled to correct one unit. */
  function openEdit(a: Asset) {
    setF({
      ...blankAsset, name: a.name, category: a.category, serial: a.serial, vendorId: a.vendorId, companyId: a.companyId,
      purchaseDate: a.purchaseDate, warrantyUntil: a.warrantyUntil, cost: String(a.cost ?? ""), condition: a.condition,
      notes: a.notes, image: a.image,
    });
    setEditingId(a.id);
    setShow(true);
  }
  function closeForm() {
    setShow(false);
    setEditingId(null);
  }

  /** After deleting, save and re-read the register so the removed units disappear everywhere. */
  async function refreshAfterDelete() {
    try { await ctx.flush?.(); await ctx.reload?.(); } catch { /* the next save or reload will catch up */ }
  }

  function deleteUnit(a: Asset) {
    const reason = note.trim();
    const ok = run((d) => deleteAssets(d, [a.id], user.name, reason), { module: "Assets", action: "Delete asset", detail: `${a.tag} ${a.serial} · ${reason}` });
    if (ok) { setAction(null); setDetailId(null); void refreshAfterDelete(); }
  }

  function saveItemEdit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!itemEdit) return;
    const cost = itemEdit.cost.trim() === "" ? null : Number(itemEdit.cost);
    const ok = run(
      (d) => updateAssetItem(d, itemEdit.item.key, { name: itemEdit.name, category: itemEdit.category, cost }, user.name),
      { module: "Assets", action: "Edit item", detail: `${itemEdit.item.name} → ${itemEdit.name.trim()}` }
    );
    if (ok) setItemEdit(null);
  }

  function deleteItem() {
    if (!itemEdit) return;
    const reason = itemEdit.reason.trim();
    const ids = itemEdit.item.units.map((u) => u.id);
    const ok = run((d) => deleteAssets(d, ids, user.name, reason), { module: "Assets", action: "Delete item", detail: `${itemEdit.item.name} (${ids.length} units) · ${reason}` });
    if (ok) { setItemEdit(null); void refreshAfterDelete(); }
  }

  function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (editingId) {
      const ok = run(
        (d) => updateAsset(d, editingId, {
          name: f.name, category: f.category, serial: f.serial, vendorId: f.vendorId, companyId: f.companyId,
          purchaseDate: f.purchaseDate, warrantyUntil: f.warrantyUntil,
          cost: Math.max(0, Number(f.cost) || 0), condition: f.condition, notes: f.notes.trim(), image: f.image,
        }, user.name),
        { module: "Assets", action: "Edit asset", detail: f.name.trim() }
      );
      if (ok) { setF(blankAsset); closeForm(); }
      return;
    }
    const quantity = Math.floor(Number(f.quantity)) || 0;
    const ok = run(
      (d) => createAssets(d, user, {
        name: f.name, category: f.category, serial: f.serial, vendorId: f.vendorId, companyId: f.companyId,
        purchaseDate: f.purchaseDate, warrantyUntil: f.warrantyUntil,
        cost: Math.max(0, Number(f.cost) || 0), condition: f.condition, notes: f.notes.trim(), image: f.image,
        quantity, codes: f.codes,
      }),
      { module: "Assets", action: quantity > 1 ? `Register ${quantity} assets` : "Register asset", detail: f.name.trim() }
    );
    if (ok) { setF(blankAsset); setShow(false); }
  }

  function openAction(mode: Exclude<AssetActionMode, null>, a: Asset) {
    const current = a.holderType === "Employee" ? `e:${a.employeeId}` : a.holderType === "Department" ? `d:${a.departmentId}` : a.holderType === "Person" ? "p:" : "";
    // Row buttons act on an asset whose panel may not be open yet.
    setDetailId(a.id);
    setAction(mode);
    setTarget(current);
    setPersonName(a.holderType === "Person" ? a.holderName ?? "" : "");
    setNote("");
    setFound(true);
    setCheckCondition(a.condition);
    setReturnCondition(a.condition || "Good");
  }

  function closeDetail() {
    setDetailId(null);
    setAction(null);
  }

  function statusChange(a: Asset, status: AssetStatus, message: string, clearHolder = false) {
    logAction(status, a, (d) => changeAssetStatus(d, {
      assetId: a.id, status,
      holderType: clearHolder ? "None" : a.holderType,
      employeeId: clearHolder ? "" : a.employeeId,
      departmentId: clearHolder ? "" : a.departmentId,
      by: user.name, note: message,
    }));
  }

  function submitAction(a: Asset) {
    if (!action) return;
    if (action === "found") {
      logAction("Mark asset found", a, (d) => markAssetFound(d, a.id, user.name, { condition: checkCondition || undefined, note: note || undefined }));
      return;
    }
    if (action === "assign" || action === "transfer") {
      const [kind, rawId] = target.split(":");
      const id = kind === "p" ? personName : rawId;
      if (!kind || !id?.trim()) { ctx.notify(kind === "p" ? "Enter the person's name." : "Select who receives the asset first.", "error"); return; }
      const holderType: AssetHolderType = kind === "e" ? "Employee" : kind === "p" ? "Person" : "Department";
      const fn = action === "assign"
        ? (d: Db) => assignAsset(d, a.id, holderType, id, user.name, note)
        : (d: Db) => transferAsset(d, a.id, holderType, id, user.name, note);
      logAction(action === "assign" ? "Assign asset" : "Transfer asset", a, fn);
      return;
    }
    if (action === "return") {
      logAction("Return to store", a, (d) => returnAssetToStore(d, a.id, user.name, {
        condition: returnCondition, note: note || undefined,
      }));
      return;
    }
    if (action === "verify") {
      logAction(found ? "Verify asset" : "Flag verification discrepancy", a, (d) => verifyAsset(d, a.id, {
        found, by: user.name, note, condition: checkCondition || undefined,
      }));
      return;
    }
    logAction("Change condition", a, (d) => changeAssetCondition(d, a.id, checkCondition, user.name, note));
  }

  const exportRows = tab === "register"
    ? [["Asset Code", "Asset ID", "Name", "Category", "Office", "Status", "Condition", "Holder", "Cost"] as (string | number)[],
       ...list.map((a) => [a.serial, a.tag, a.name, a.category, db.companies.find((c) => c.id === a.companyId)?.name ?? "", a.status, a.condition, assetHolderLabel(db, a), a.cost] as (string | number)[])]
    : [report.columns, ...report.rows.map((row) => report.columns.map((c) => row[c] ?? ""))];
  const exportFile = tab === "register" ? "assets" : `asset-${reportId}`;
  const exportTitle = tab === "register" ? "Asset register" : `Asset report: ${ASSET_REPORTS.find((r) => r.id === reportId)?.label ?? reportId}`;

  return (
    <div data-rc-module="assets" className="rc-asset-page">
      <section className="rc-asset-hero-editorial">
        <div className="rc-asset-hero-copy">
          <p className="rc-asset-eyebrow text-[#E7B96F]">Fixed asset studio · register 01</p>
          <h1>Asset Register</h1>
          <p className="rc-asset-hero-lede">A single, trusted record for every tagged asset — where it is, who holds it, what condition it is in, and everything that has happened to it.</p>
          <div className="mt-7 flex flex-wrap items-center gap-3">
            <button className={`${btnPrimary} rc-asset-cta`} disabled={!allowed} onClick={() => openRegister()}><Plus size={16} /> Register Asset</button>
            <ExportMenu className="rc-asset-hero-secondary" title={exportTitle} file={exportFile} rows={exportRows} />
          </div>
          <div className="rc-asset-hero-footnote"><span className="rc-asset-live-dot" /> Live register · {assets.length} record{assets.length === 1 ? "" : "s"}</div>
        </div>
        <div className="rc-asset-hero-art"><AssetHeroArtwork /></div>
      </section>

      <div className="rc-asset-workspace-rail" role="tablist" aria-label="Asset workspace">
        <span className="rc-asset-rail-label">Workspace</span>
        {([
          ["register", "Register", Layers3],
          ["reports", "Reports", ClipboardList],
        ] as const).map(([id, label, Icon]) => (
          <button
            key={id}
            role="tab"
            aria-selected={tab === id}
            onClick={() => setTab(id)}
            className={`rc-asset-tab ${tab === id ? "is-active" : ""}`}
          >
            <Icon size={15} /> {label}
          </button>
        ))}
        <span className="rc-asset-rail-hint">{tab === "register" ? "Browse · manage · verify" : "Live summaries · export"}</span>
      </div>

      {!allowed && <Notice tone="amber">Your role can view asset records but cannot change them.</Notice>}

      {tab === "register" ? (
        <div className="space-y-5">
          <AssetOverview total={assets.length} assigned={assets.filter((a) => a.status === "Assigned").length} activeValue={activeValue} discrepancyCount={discrepancyCount} statusCounts={statusCounts} onWatch={() => { setReportId("verification"); setTab("reports"); }} />

          <section className="rc-asset-browse" aria-label="Asset register">
            <AssetCategoryRail entries={categories} value={categoryFilter} onChange={setCategoryFilter} />
            <div className="rc-asset-collection min-w-0">
              <div className="rc-asset-collection-head">
                <div>
                  <p className="rc-asset-eyebrow">The collection</p>
                  <h2 className="mt-1 text-lg font-semibold tracking-[-0.02em] text-[#223246]">Registered items <span className="ml-1 font-normal text-[#8694A6]">({shownItems.length} item{shownItems.length === 1 ? "" : "s"} · {list.length} unit{list.length === 1 ? "" : "s"})</span></h2>
                  <p className="mt-1 text-xs text-[#8694A6]">Identical assets are grouped. Open an item to see each unit and who holds it.</p>
                </div>
                <div className="rc-asset-filters">
                  <SlidersHorizontal size={15} className="hidden text-[#8694A6] sm:block" aria-hidden="true" />
                  <select aria-label="Filter assets by status" className="rc-asset-filter" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                    {["All", ...ASSET_STATUSES].map((s) => <option key={s} value={s}>{s === "All" ? "All statuses" : s}</option>)}
                  </select>
                  <select aria-label="Filter assets by condition" className="rc-asset-filter" value={conditionFilter} onChange={(e) => setConditionFilter(e.target.value)}>
                    {["All", ...ASSET_CONDITIONS].map((c) => <option key={c} value={c}>{c === "All" ? "All conditions" : c}</option>)}
                  </select>
                  <LabeledSearchBox value={q} onChange={setQ} label="Search assets" />
                </div>
              </div>
              <Table heads={["Item", "Total", "Assigned", "Available", "Value", "Actions"]} min={980} empty="No assets match this view. Register one to start the fixed-asset record.">
                {shownItems.flatMap((item) => {
                  const expanded = filtering || openItems.has(item.key);
                  const units = filtering ? item.units.filter((u) => matchingIds.has(u.id)) : item.units;
                  const head = (
                    <tr key={item.key} className="rc-asset-row border-b border-[#EEF1F5]">
                      <td className={td}>
                        <button type="button" className="flex w-full items-center gap-3 text-left" aria-expanded={expanded} onClick={() => toggleItem(item.key)}>
                          <ChevronRight size={15} className={`shrink-0 text-[#8694A6] transition-transform ${expanded ? "rotate-90" : ""}`} aria-hidden="true" />
                          <AssetThumb asset={item.units[0]} className="h-12 w-14" />
                          <span className="min-w-0">
                            <span className="block truncate text-[13px] font-semibold text-[#223246]">{item.name}</span>
                            <span className="mt-1 block truncate text-[11px] text-[#8694A6]">{item.category}</span>
                            {(item.underRepair > 0 || item.lost > 0 || item.disposed > 0) && (
                              <span className="mt-1 block text-[10px] text-[#9E6A35]">
                                {[item.underRepair && `${item.underRepair} under repair`, item.lost && `${item.lost} lost`, item.disposed && `${item.disposed} disposed`].filter(Boolean).join(" · ")}
                              </span>
                            )}
                          </span>
                        </button>
                      </td>
                      <td className={td}><span className="text-base font-semibold text-[#223246]">{item.total}</span></td>
                      <td className={td}><span className="text-base font-semibold text-[#315D92]">{item.assigned}</span></td>
                      <td className={td}><span className={`text-base font-semibold ${item.available > 0 ? "text-[#0B6B52]" : "text-[#9E3535]"}`}>{item.available}</span></td>
                      <td className={`${td} whitespace-nowrap text-[12px] text-[#5D6B80]`}>
                        <p className="text-[13px] font-semibold text-[#42516B]">{money(item.totalValue)}</p>
                        <p className="mt-1">Assigned {money(item.assignedValue)}</p>
                        <p>Available {money(item.availableValue)}</p>
                      </td>
                      <td className={td}>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {allowed && item.available > 0 && <button aria-label={`Assign one ${item.name}`} className="rc-asset-row-action" onClick={() => assignNext(item.key)}><UserRound size={14} /> Assign 1</button>}
                          {allowed && <button aria-label={`Register more ${item.name}`} className="rc-asset-row-action" onClick={() => openRegister({ name: item.name, category: item.category })}><Plus size={14} /> Register more</button>}
                          {allowed && <button aria-label={`Edit item ${item.name}`} className="rc-asset-row-action" onClick={() => setItemEdit({ item, name: item.name, category: item.category, cost: "", reason: "" })}><Pencil size={14} /> Edit item</button>}
                        </div>
                      </td>
                    </tr>
                  );
                  if (!expanded) return [head];
                  return [head, (
                    <tr key={`${item.key}-units`}>
                      <td colSpan={6} className="bg-[#F7F9FB] px-4 py-3">
                        <Table heads={["Unit", "Status", "Custody", "Condition", "Value", "Actions"]} min={900} empty="No units match the filters.">
                          {units.map((a) => (
                            <tr key={a.id} className="rc-asset-row border-b border-[#EEF1F5]" data-selected={detailId === a.id ? "true" : "false"}>
                              <td className={td}>
                                <p className="rc-asset-tag text-[12px] font-semibold text-[#223246]">{a.serial || "no asset code"}</p>
                                <p className="rc-asset-tag mt-1 text-[11px] text-[#8694A6]">{a.tag}</p>
                              </td>
                              <td className={td}><AssetStatusPill status={a.status} /></td>
                              <td className={td}>
                                <p className="text-[13px] font-medium text-[#42516B]">{assetHolderLabel(db, a)}</p>
                                <p className="mt-1 text-[11px] text-[#8694A6]">{db.companies.find((c) => c.id === a.companyId)?.name ?? "No office"}</p>
                              </td>
                              <td className={td}><AssetConditionPill condition={a.condition} />{a.discrepancy === true && <p className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-[#9E3535]"><AlertCircle size={11} /> Discrepancy</p>}</td>
                              <td className={`${td} whitespace-nowrap text-[13px] font-semibold text-[#42516B]`}>{money(a.cost)}</td>
                              <td className={td}>
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <button className="rc-asset-row-action" onClick={() => { setDetailId(a.id); setAction(null); }}><Eye size={14} /> Open</button>
                                  {allowed && a.status === "In Store" && <button aria-label={`Assign ${a.name} ${a.serial}`} className="rc-asset-row-action" onClick={() => openAction("assign", a)}><UserRound size={14} /> Assign</button>}
                                  {allowed && a.status === "Assigned" && <button className="rc-asset-row-action" onClick={() => openAction("transfer", a)}><ArrowLeftRight size={14} /> Transfer</button>}
                                  {allowed && a.status === "Assigned" && <button className="rc-asset-row-action" onClick={() => openAction("return", a)}><RotateCcw size={14} /> Return</button>}
                                  {allowed && a.status !== "Disposed" && a.status !== "Lost" && <button className="rc-asset-row-action" onClick={() => openAction("verify", a)}><ShieldCheck size={14} /> Verify</button>}
                                  {allowed && a.status === "Lost" && <button aria-label={`Mark ${a.name} ${a.serial} as found`} className="rc-asset-row-action" onClick={() => openAction("found", a)}><CheckCircle2 size={14} /> Found</button>}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </Table>
                      </td>
                    </tr>
                  )];
                })}
              </Table>
            </div>
          </section>
        </div>
      ) : (
        <AssetReportStudio reportId={reportId} setReportId={setReportId} report={report} exportMenu={<ExportMenu className={`${btnGhost} rc-asset-export`} title={exportTitle} file={exportFile} rows={exportRows} />} />
      )}

      {show && <AssetRegisterDialog db={db} form={f} setForm={setF} onClose={closeForm} onSubmit={save} editing={editingId ? assets.find((a) => a.id === editingId) : undefined} />}

      {itemEdit && (() => {
        const blocked = itemEdit.item.units.map(assetDeleteBlocker).filter(Boolean) as string[];
        return (
          <DialogCard title={`Edit item: ${itemEdit.item.name}`} onClose={() => setItemEdit(null)}>
            <form onSubmit={saveItemEdit} className="space-y-4">
              <p className="text-sm text-slate-600">Changes apply to all {itemEdit.item.units.length} unit{itemEdit.item.units.length === 1 ? "" : "s"} of this item. To fix one unit only, open that unit and use <strong>Edit</strong>.</p>
              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Asset Name *"><input required maxLength={120} className={inputCls} value={itemEdit.name} onChange={(e) => setItemEdit({ ...itemEdit, name: e.target.value })} /></Field>
                <Field label="Category"><input className={inputCls} list="asset-categories-edit" value={itemEdit.category} onChange={(e) => setItemEdit({ ...itemEdit, category: e.target.value })} /></Field>
                <Field label="Value of 1 unit (BDT)"><input type="number" min="0" step="any" className={inputCls} value={itemEdit.cost} onChange={(e) => setItemEdit({ ...itemEdit, cost: e.target.value })} placeholder="Leave empty to keep each unit's value" /></Field>
                <datalist id="asset-categories-edit">{Array.from(new Set([...DEFAULT_ASSET_CATEGORIES, ...assets.map((a) => a.category?.trim()).filter(Boolean)])).map((c) => <option key={c} value={c} />)}</datalist>
              </div>
              <div className="flex gap-2"><button className={btnPrimary} type="submit"><Pencil size={15} /> Save changes</button><button type="button" className={btnGhost} onClick={() => setItemEdit(null)}>Cancel</button></div>
            </form>
            <div className="mt-6 rounded-xl border border-[#FECACA] p-4">
              <p className="text-sm font-semibold text-[#B91C1C]">Delete this item</p>
              {blocked.length > 0 ? (
                <div className="mt-2 space-y-1 text-xs text-slate-600">
                  <p>This item cannot be deleted because some units have been used. Their history must be kept; use <strong>Dispose</strong> on those units instead.</p>
                  <ul className="list-disc pl-5">{blocked.slice(0, 5).map((b) => <li key={b}>{b}</li>)}</ul>
                </div>
              ) : (
                <div className="mt-2 space-y-3">
                  <p className="text-xs text-slate-600">Only for items registered by mistake. All {itemEdit.item.units.length} unit(s) disappear from the register; who deleted them and why is kept on record.</p>
                  <Field label="Reason *"><input className={inputCls} value={itemEdit.reason} onChange={(e) => setItemEdit({ ...itemEdit, reason: e.target.value })} placeholder="e.g. registered twice by mistake" /></Field>
                  <button type="button" className={btnDanger} disabled={!itemEdit.reason.trim()} onClick={() => { if (window.confirm(`Delete all ${itemEdit.item.units.length} unit(s) of ${itemEdit.item.name}?`)) deleteItem(); }}><AlertTriangle size={14} /> Delete {itemEdit.item.units.length} unit{itemEdit.item.units.length === 1 ? "" : "s"}</button>
                </div>
              )}
            </div>
          </DialogCard>
        );
      })()}

      {detail && (
        <AssetDrawer title={detail.name} subtitle={`Asset Code ${detail.serial || "not set"} · ${detail.tag}`} onClose={closeDetail}>
          <div className="space-y-7">
            <div className="rc-asset-profile-cover">
              <AssetThumb asset={detail} className="h-24 w-28" preview />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2"><AssetStatusPill status={detail.status} /><AssetConditionPill condition={detail.condition} />{detail.discrepancy === true && <span className="inline-flex items-center gap-1 rounded-full bg-[#FBE9E9] px-2 py-0.5 text-[10px] font-semibold text-[#9E3535]"><AlertCircle size={11} /> Discrepancy</span>}</div>
                <p className="rc-asset-tag mt-3 text-[11px] font-semibold tracking-wide text-[#315D92]">{detail.tag}</p>
                <p className="mt-2 text-xs leading-5 text-[#5D6B80]">{detail.notes || "No notes recorded for this asset."}</p>
                <div className="mt-4 flex flex-wrap gap-2">
                  {allowed && detail.status === "In Store" && <button className={`${btnPrimary} rc-asset-cta`} onClick={() => openAction("assign", detail)}><UserRound size={14} /> Assign</button>}
                  {allowed && detail.status === "Assigned" && <button className={btnGhost} onClick={() => openAction("transfer", detail)}><ArrowLeftRight size={14} /> Transfer</button>}
                  {allowed && detail.status === "Assigned" && <button className={btnGhost} onClick={() => openAction("return", detail)}><RotateCcw size={14} /> Return</button>}
                  {allowed && detail.status !== "Disposed" && detail.status !== "Lost" && <button className={btnGhost} onClick={() => openAction("verify", detail)}><ShieldCheck size={14} /> Verify</button>}
                  {allowed && detail.status === "Lost" && <button className={`${btnPrimary} rc-asset-cta`} onClick={() => openAction("found", detail)}><CheckCircle2 size={14} /> Mark as found</button>}
                  {allowed && <button className={btnGhost} onClick={() => openEdit(detail)}><Pencil size={14} /> Edit</button>}
                  {allowed && <button className={btnDanger} onClick={() => openAction("delete", detail)}><AlertTriangle size={14} /> Delete</button>}
                </div>
              </div>
            </div>

            <section className="rc-asset-profile-section">
              <div className="rc-asset-section-title"><span>01</span><h3>Asset details</h3><i /></div>
              <div className="rc-asset-meta-grid">
                <AssetMeta label="Asset Code" value={<span className="rc-asset-tag text-[#315D92]">{detail.serial || "Not set"}</span>} icon={<TagIcon size={11} />} />
                <AssetMeta label="Asset ID" value={detail.tag} icon={<TagIcon size={11} />} />
                <AssetMeta label="Office" value={db.companies.find((c) => c.id === detail.companyId)?.name ?? "—"} icon={<MapPin size={11} />} />
                <AssetMeta label="Category" value={detail.category || "Uncategorised"} icon={<Layers3 size={11} />} />
                <AssetMeta label="Acquired" value={detail.purchaseDate || "—"} icon={<CalendarDays size={11} />} />
                <AssetMeta label="Value" value={money(detail.cost)} icon={<Wallet size={11} />} />
                <AssetMeta label="Last updated" value={detail.updatedAt || detail.createdAt || "—"} icon={<History size={11} />} />
              </div>
            </section>

            <section className="rc-asset-profile-section">
              <div className="rc-asset-section-title"><span>02</span><h3>Current custody</h3><i /></div>
              <div className="rc-asset-custody">
                <div className="flex items-start gap-3">
                  <span className="rc-asset-mini-icon bg-[#E8F0FA] text-[#315D92]"><UserRound size={15} /></span>
                  <div>
                    <p className="text-sm font-semibold text-[#223246]">{assetHolderLabel(db, detail)}</p>
                    <p className="mt-1 text-[11px] text-[#8694A6]">{detail.holderType === "None" ? (detail.status === "In Store" ? "Available for assignment" : `Status: ${detail.status}`) : detail.holderType === "Person" ? "Held by a person not on the employee list" : `Holder type: ${detail.holderType}`}</p>
                  </div>
                </div>
                {allowed && <button className={btnGhost} onClick={() => openAction("condition", detail)}><Wrench size={14} /> Change condition</button>}
              </div>
            </section>

            <section className="rc-asset-profile-section">
              <div className="rc-asset-section-title"><span>03</span><h3>Physical verification</h3><i /></div>
              <div className="rc-asset-verification">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-[#223246]">{detail.verification ? `${detail.verification.result} · ${detail.verification.at}` : "No physical check recorded yet"}</p>
                  <p className="mt-1.5 text-xs leading-5 text-[#5D6B80]">{detail.verification ? `Recorded by ${detail.verification.by}` : "Run a physical check to record location and condition."}</p>
                  {detail.verification?.note && <p className="mt-2 text-[11px] text-[#8694A6]">{detail.verification.note}</p>}
                </div>
                {detail.discrepancy === true ? <span className="inline-flex items-center gap-1 rounded-full bg-[#FBE9E9] px-2.5 py-1 text-[11px] font-semibold text-[#9E3535]"><AlertCircle size={12} /> Discrepancy</span> : detail.verification && <span className="inline-flex items-center gap-1 rounded-full bg-[#E7F5EF] px-2.5 py-1 text-[11px] font-semibold text-[#0B6B52]"><CheckCircle2 size={12} /> Located</span>}
              </div>
            </section>

            {action && (
              <section className="rc-asset-operation" aria-live="polite">
                <div className="mb-4 flex items-center justify-between gap-2">
                  <div>
                    <p className="rc-asset-eyebrow text-[#B98A48]">Lifecycle action</p>
                    <h3 className="mt-1 text-sm font-semibold capitalize text-white">{action === "condition" ? "Change condition" : action === "verify" ? "Record physical check" : action === "return" ? "Return to store" : action === "found" ? "Mark as found" : action === "delete" ? "Delete this unit" : `${action} asset`}</h3>
                  </div>
                  <button className="rc-asset-close rc-asset-close-light" onClick={() => setAction(null)}>Cancel</button>
                </div>
                <div className="space-y-3">
                  {action === "assign" && (() => {
                    // Any free unit of the same item can be handed out instead of the suggested one.
                    const choices = availableUnits(assets, assetItemKey(detail));
                    return choices.length > 1 ? (
                      <Field label={`Unit to hand out (${choices.length} available)`}>
                        <select className={inputCls} value={detail.id} onChange={(e) => setDetailId(e.target.value)}>
                          {choices.map((u) => <option key={u.id} value={u.id}>{u.serial || "no asset code"} · {u.tag} · {u.condition}</option>)}
                        </select>
                      </Field>
                    ) : null;
                  })()}
                  {(action === "assign" || action === "transfer") && (
                    <>
                      <Field label="New holder">
                        <select className={inputCls} value={target} onChange={(e) => setTarget(e.target.value)}>
                          <option value="">Select who receives it</option>
                          <optgroup label="Employees">{db.employees.filter((e) => e.status === "Active").map((e) => <option key={e.id} value={`e:${e.id}`}>{e.empId} — {e.name}</option>)}</optgroup>
                          <optgroup label="Departments">{db.departments.map((d) => <option key={d.id} value={`d:${d.id}`}>{deptName(db, d.id)}</option>)}</optgroup>
                          <optgroup label="Someone else"><option value="p:">Other person (type a name)…</option></optgroup>
                        </select>
                      </Field>
                      {target === "p:" && (
                        <Field label="Person's name"><input autoFocus maxLength={80} className={inputCls} value={personName} onChange={(e) => setPersonName(e.target.value)} placeholder="e.g. a consultant or guest" /></Field>
                      )}
                    </>
                  )}
                  {action === "found" && (
                    <Field label="Condition when found">
                      <select className={inputCls} value={checkCondition} onChange={(e) => setCheckCondition(e.target.value)}>{ASSET_CONDITIONS.map((c) => <option key={c}>{c}</option>)}</select>
                    </Field>
                  )}
                  {action === "return" && (
                    <Field label="Observed condition">
                      <select className={inputCls} value={returnCondition} onChange={(e) => setReturnCondition(e.target.value)}>{ASSET_CONDITIONS.map((c) => <option key={c}>{c}</option>)}</select>
                    </Field>
                  )}
                  {action === "verify" && (
                    <>
                      <div className="grid grid-cols-2 gap-2">
                        {[{ v: true, label: "Found / matched" }, { v: false, label: "Discrepancy" }].map((o) => (
                          <button key={String(o.v)} type="button" onClick={() => setFound(o.v)} className={`rc-asset-choice ${found === o.v ? "is-active" : ""}`}>{o.label}</button>
                        ))}
                      </div>
                      <Field label="Observed condition">
                        <select className={inputCls} value={checkCondition} onChange={(e) => setCheckCondition(e.target.value)}>{ASSET_CONDITIONS.map((c) => <option key={c}>{c}</option>)}</select>
                      </Field>
                    </>
                  )}
                  {action === "condition" && (
                    <Field label="New condition">
                      <select className={inputCls} value={checkCondition} onChange={(e) => setCheckCondition(e.target.value)}>{ASSET_CONDITIONS.map((c) => <option key={c}>{c}</option>)}</select>
                    </Field>
                  )}
                  {action === "delete" ? (() => {
                    const blocker = assetDeleteBlocker(detail);
                    return blocker ? (
                      <p className="rounded-lg bg-white/10 p-3 text-xs leading-5 text-[#F8D7D7]">{blocker}</p>
                    ) : (
                      <>
                        <p className="text-xs leading-5 text-[#C9D6E4]">Only for a unit registered by mistake. It disappears from the register, counts and reports; who deleted it and why is kept on record.</p>
                        <Field label="Reason *"><input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. registered twice by mistake" /></Field>
                        <button className={btnDanger} disabled={!note.trim()} onClick={() => { if (window.confirm(`Delete ${detail.name} (${detail.serial || detail.tag})?`)) deleteUnit(detail); }}><AlertTriangle size={14} /> Delete permanently</button>
                      </>
                    );
                  })() : (
                    <>
                      <Field label="Note"><input className={inputCls} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional context for the history record" /></Field>
                      <button className={`${btnPrimary} rc-asset-cta`} onClick={() => submitAction(detail)}>{action === "found" ? "Mark as found" : `Save ${action === "verify" ? "check" : "change"}`}</button>
                    </>
                  )}
                </div>
              </section>
            )}

            <section className="rc-asset-profile-section">
              <div className="rc-asset-section-title"><span>04</span><h3>Lifecycle history</h3><i /><b className="text-[11px] font-medium text-[#8694A6]">{detail.history.length} events</b></div>
              <AssetTimeline history={detail.history} />
            </section>

            {allowed && (detail.status === "In Store" || detail.status === "Assigned" || detail.status === "Under Repair") && (
              <section className="rc-asset-profile-section border-t border-[#E7EBF1] pt-6">
                <div className="rc-asset-section-title"><span>05</span><h3>Status controls</h3><i /></div>
                <div className="flex flex-wrap gap-2">
                  {detail.status !== "Under Repair" && <button className={btnGhost} onClick={() => statusChange(detail, "Under Repair", "Sent for repair")}><Wrench size={14} /> Send for repair</button>}
                  {detail.status === "Under Repair" && <button className={btnGhost} onClick={() => statusChange(detail, "In Store", "Repair completed", true)}><CheckCircle2 size={14} /> Back to store</button>}
                  {detail.status === "Under Repair" && <button className={btnDanger} onClick={() => { if (window.confirm(`Dispose ${detail.name}? This status change is permanent.`)) statusChange(detail, "Disposed", "Disposed", true); }}><Power size={14} /> Dispose</button>}
                  <button className={btnDanger} onClick={() => { if (window.confirm(`Mark ${detail.name} as lost? Its holder will be cleared.`)) statusChange(detail, "Lost", "Marked lost", true); }}><AlertTriangle size={14} /> Mark lost</button>
                </div>
              </section>
            )}
          </div>
        </AssetDrawer>
      )}
    </div>
  );
}
