/**
 * Group companies, office types, designations and asset codes.
 *
 * Pure helpers shared by the forms (instant messages) and by the server save
 * route (authoritative checks), so both sides apply the same rules.
 */

export type GroupCompany = { name: string; code: string; type: string; designations: string[] };

/** The group's companies. Created as offices at first setup; editable afterwards. */
export const GROUP_COMPANIES: GroupCompany[] = [
  {
    name: "RC Property Development Limited", code: "RCPDL", type: "Real Estate",
    designations: ["Managing Director (MD)", "Chief Executive Officer (CEO)", "Director", "Assistant Director", "General Manager", "Project Manager", "Project Engineer", "Civil Engineer", "Architect", "Site Engineer", "Site Supervisor", "Sales Manager", "Assistant Manager – Sales", "Sales Executive", "Marketing Manager", "Marketing Executive", "Customer Relationship Executive", "Land Acquisition Officer", "Legal Officer", "Accounts Officer"],
  },
  {
    name: "RC Holdings Limited", code: "RCHL", type: "Real Estate / Holdings",
    designations: ["Managing Director", "Director", "Assistant Director", "Project Coordinator", "Project Engineer", "Civil Engineer", "Site Engineer", "Site Supervisor", "Architect", "Sales Executive", "Senior Sales Executive", "Marketing Executive", "Customer Relationship Executive", "Land Officer", "Legal Officer", "Accounts Executive"],
  },
  {
    name: "Real Capita Trade International", code: "RCTI", type: "Trading",
    designations: ["Managing Director", "Director", "Business Development Executive", "Sales Executive", "Sales Manager", "Purchase Officer", "Procurement Executive", "Import Officer", "Export Officer", "Supply Chain Officer", "Logistics Officer", "Warehouse Officer", "Store Keeper", "Inventory Officer", "Accounts Executive", "Customer Support Executive"],
  },
  {
    name: "Afseen Construction", code: "AFC", type: "Construction",
    designations: ["Managing Director", "Project Director", "Project Manager", "Construction Manager", "Chief Engineer", "Civil Engineer", "Structural Engineer", "Architect", "Assistant Architect", "Site Engineer", "Assistant Engineer", "Site Supervisor", "Quantity Surveyor", "Estimation Engineer", "Safety Officer", "Procurement Officer", "Store Keeper", "Draftsman", "Accounts Officer"],
  },
  {
    name: "Afseen Agro & Firm", code: "AFAF", type: "Agriculture",
    designations: ["Farm Manager", "Farm Supervisor", "Agriculture Officer", "Agricultural Engineer", "Livestock Officer", "Poultry Farm Supervisor", "Fisheries Officer", "Production Supervisor", "Quality Control Officer", "Feed Management Officer", "Store Keeper", "Accounts Officer", "Farm Worker"],
  },
  {
    name: "Rural Economy Skill Development Academy (RESDA)", code: "RESDA", type: "Training / Education",
    designations: ["Principal", "Academic Coordinator", "Training Manager", "Training Coordinator", "Instructor", "IT Trainer", "Software Trainer", "Web Developer", "Software Engineer", "Business Analyst", "Graphic Designer", "Student Counselor", "Admission Officer", "Lab Assistant", "Accounts Officer"],
  },
  {
    name: "RCG Global Trade LLC", code: "RCGGT", type: "International Trade",
    designations: ["Managing Director", "Business Development Manager", "International Business Executive", "Import Manager", "Export Manager", "Trade Officer", "Supply Chain Manager", "Logistics Coordinator", "Procurement Officer", "Documentation Officer", "Accounts Executive"],
  },
  {
    name: "ATG Technical Service", code: "ATGTS", type: "Technical Services",
    designations: ["Technical Manager", "Technical Supervisor", "Service Engineer", "Electrical Engineer", "Mechanical Engineer", "IT Support Engineer", "Network Engineer", "Maintenance Engineer", "Technician", "Field Service Technician", "Service Coordinator", "Quality Control Officer"],
  },
  {
    name: "RC TentMartin", code: "RCTM", type: "Hospitality / Resort",
    designations: ["Resort Manager", "Operations Manager", "Front Office Manager", "Receptionist", "Guest Relations Officer", "Reservation Officer", "Restaurant Manager", "Chef", "Assistant Chef", "Housekeeping Supervisor", "Housekeeping Staff", "Maintenance Technician", "Security Guard", "Accounts Officer"],
  },
];

/**
 * Office Type options: the old office categories and company types merged with
 * the group's business types, without duplicates. "Other" stays last.
 */
export const OFFICE_TYPES = [
  "Office", "Corporate Office", "Sales Office", "Warehouse",
  "Group Concern", "Property Development", "Holdings", "Corporate Services",
  ...GROUP_COMPANIES.map((c) => c.type),
].filter((t, i, all) => all.findIndex((x) => x.toLowerCase() === t.toLowerCase()) === i).concat("Other");

type OfficeLike = { id: string; name: string; code?: string; type?: string; location?: string; status?: string; designations?: unknown };
type EmployeeLike = { id: string; companyId: string; designation?: string };
type AssetLike = { id: string; serial?: string; removedAt?: string };

export const cleanText = (s: string) => s.trim().replace(/\s+/g, " ");
const key = (s: unknown) => (typeof s === "string" ? cleanText(s).toLowerCase() : "");

/** Designations stored on one office record (tolerates old records without the list). */
export function officeDesignations(office: OfficeLike | undefined): string[] {
  return Array.isArray(office?.designations) ? (office.designations as unknown[]).filter((d): d is string => typeof d === "string" && d.trim() !== "") : [];
}

/**
 * The designation list of the company an office belongs to. Offices sharing a
 * company name share one list, so a company with several offices stays consistent.
 */
export function companyDesignations(companies: OfficeLike[], officeId: string): string[] {
  const office = companies.find((c) => c.id === officeId);
  if (!office) return [];
  const out: string[] = [];
  for (const c of [office, ...companies.filter((x) => x.id !== office.id && key(x.name) === key(office.name))]) {
    for (const d of officeDesignations(c)) if (!out.some((x) => key(x) === key(d))) out.push(d);
  }
  return out;
}

export function designationBelongs(companies: OfficeLike[], officeId: string, designation: string): boolean {
  return companyDesignations(companies, officeId).some((d) => key(d) === key(designation));
}

/** Dropdown label: the name, plus the location (or code) when another office has the same name. */
export function officeOptionLabel(companies: OfficeLike[], office: OfficeLike): string {
  const repeated = companies.some((c) => c.id !== office.id && key(c.name) === key(office.name));
  if (!repeated) return office.name;
  return `${office.name} — ${cleanText(office.location ?? "") || office.code || ""}`.trim();
}

/** Distinct company names in use, first spelling wins. */
export function companyNames(companies: OfficeLike[]): string[] {
  const out: string[] = [];
  for (const c of companies) if (c.name && !out.some((n) => key(n) === key(c.name))) out.push(cleanText(c.name));
  return out;
}

/** Splits typed designations (one per line or comma separated), trimmed and without duplicates. */
export function parseDesignations(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(/[\n,]/)) {
    const d = cleanText(part);
    if (d && !out.some((x) => key(x) === key(d))) out.push(d);
  }
  return out;
}

/**
 * Next asset codes after the first one: a trailing number counts up with the
 * same padding ("LAP-0007" → "LAP-0008"); otherwise "-2", "-3"… is appended.
 */
export function suggestAssetCodes(first: string, count: number): string[] {
  const base = first.trim();
  if (!base || count < 1) return [];
  const m = /^(.*?)(\d+)$/.exec(base);
  return Array.from({ length: count }, (_, i) => {
    if (i === 0) return base;
    if (m) return `${m[1]}${String(Number(m[2]) + i).padStart(m[2].length, "0")}`;
    return `${base}-${i + 1}`;
  });
}

const asArray = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? (v as Record<string, unknown>[]).filter((x) => x && typeof x === "object") : []);

/**
 * Server-side rules for records that are new or changed in a save, compared
 * with the state currently stored. Old records that are not touched are never
 * rejected, so legacy data keeps loading and saving.
 */
export function validateOrgChanges(prevState: unknown, nextState: unknown): { ok: true } | { ok: false; error: string } {
  const prev = (prevState && typeof prevState === "object" ? prevState : {}) as Record<string, unknown>;
  const next = (nextState && typeof nextState === "object" ? nextState : {}) as Record<string, unknown>;

  const companies = asArray(next.companies) as unknown as OfficeLike[];
  const prevCompanies = new Map((asArray(prev.companies) as unknown as OfficeLike[]).map((c) => [c.id, c]));
  for (const c of companies) {
    if (c.designations !== undefined && (!Array.isArray(c.designations) || (c.designations as unknown[]).some((d) => typeof d !== "string"))) {
      return { ok: false, error: `Office ${c.name}: designations must be a list of names.` };
    }
    const before = prevCompanies.get(c.id);
    if (before && key(before.code) === key(c.code)) continue;
    if (!key(c.code)) return { ok: false, error: `Office ${c.name} needs a unique code.` };
    if (companies.some((x) => x.id !== c.id && key(x.code) === key(c.code))) {
      return { ok: false, error: `Office code ${c.code} is already used by another office.` };
    }
  }

  const prevEmployees = new Map((asArray(prev.employees) as unknown as EmployeeLike[]).map((e) => [e.id, e]));
  for (const e of asArray(next.employees) as unknown as EmployeeLike[]) {
    const before = prevEmployees.get(e.id);
    const changed = !before || before.companyId !== e.companyId || key(before.designation) !== key(e.designation);
    if (!changed || !key(e.designation)) continue;
    if (!designationBelongs(companies, e.companyId, e.designation as string)) {
      return { ok: false, error: `Designation "${e.designation}" is not in the selected company's list. Choose a valid designation.` };
    }
  }

  const prevAssets = new Map((asArray(prev.assets) as unknown as AssetLike[]).map((a) => [a.id, a]));
  for (const a of asArray(next.assets) as unknown as AssetLike[]) {
    if (a.removedAt) continue;
    const before = prevAssets.get(a.id);
    if ((before ? (before.serial ?? "") !== (a.serial ?? "") : true) && !key(a.serial)) {
      return { ok: false, error: "Every asset needs an asset code." };
    }
  }
  return { ok: true };
}
