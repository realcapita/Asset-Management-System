import pg from "pg";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { hashPassword, verifyPassword as verifyPasswordHash, isCredentialFormat } from "./password.ts";
import { parseAndValidateSetupBody, type SetupBody, type SetupReply, type SetupLogger } from "./setup.ts";
import { filePathFor, UPLOAD_DIR } from "./file-storage.ts";
import { pgBaseUrl, pgDecodedPassword } from "./pg-env.ts";
import { runPgMigrations } from "./migrations.ts";
import { checkSetupCode } from "./setup-code.ts";
import type { ExpectedVersion, StateTransform } from "./state-save.ts";

const { Pool } = pg;

/**
 * Builds the pg Pool options from environment variables.
 *
 * When DATABASE_URL is set it is used as the connection string. If the URL
 * itself carries no password but PGPASSWORD is present in the environment,
 * the password is appended to the URL so SCRAM auth receives a string and
 * never hits "client password must be a string". When DATABASE_URL is unset,
 * the individual PG* variables are used with PGPASSWORD as the password.
 */
export function poolOptions(): pg.PoolConfig {
  const common = {
    max: parseInt(process.env.PGPOOL_MAX ?? "10"),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    // Verify TLS certificates by default. Only an explicit opt-out (for a
    // self-signed private CA you control) may disable verification.
    ssl: process.env.PGSSLMODE === "require"
      ? { rejectUnauthorized: process.env.PGSSL_REJECT_UNAUTHORIZED !== "false" }
      : undefined,
  };

  // pg-connection-string decodes %XX sequences in the password but treats a
  // raw "@" as the authority separator. Normalize through pgDecodedPassword()
  // so both an encoded (%40) and a literal @ in DATABASE_URL yield the
  // correct literal password string.
  const url = pgBaseUrl();
  const password = pgDecodedPassword(url) || process.env.PGPASSWORD;
  if (process.env.DATABASE_URL) {
    if (password) url.password = password;
    return { connectionString: url.toString(), ...common };
  }

  return {
    host: url.hostname || process.env.PGHOST || "localhost",
    port: url.port ? Number(url.port) : parseInt(process.env.PGPORT ?? "5432"),
    database: url.pathname.replace(/^\//, "") || process.env.PGDATABASE || "pids",
    user: url.username || process.env.PGUSER || "postgres",
    password,
    ...common,
  };
}

/* =========================================================
   PostgreSQL Connection Pool
   ========================================================= */

let _pool: pg.Pool | null = null;

export function getPool(): pg.Pool {
  if (!_pool) {
    _pool = new Pool(poolOptions());
    _pool.on("error", (err) => {
      console.error("Unexpected PostgreSQL pool error:", err);
    });
  }
  return _pool;
}

/**
 * Backward-compatible pool export. Prefer getPool() in new code.
 * Lazy-initialized on first property access to avoid module-load connections.
 */
export const pool: pg.Pool = new Proxy({} as pg.Pool, {
  get(_target, prop, receiver) {
    const p = getPool() as unknown as Record<PropertyKey, unknown>;
    const value = Reflect.get(p, prop, receiver);
    return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(p) : value;
  },
}) as pg.Pool;

export async function closePool(): Promise<void> {
  if (_pool) {
    const p = _pool;
    _pool = null;
    await p.end();
  }
}

/* =========================================================
   Schema Initialization
   ========================================================= */

const SCHEMA_SQL = `
-- ============================================================
-- EXTENSIONS
-- ============================================================
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================
-- USERS & AUTHENTICATION
-- ============================================================
CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('Super Admin','Sub Admin','Manager','Receptionist')),
    employee_id TEXT,
    active BOOLEAN NOT NULL DEFAULT true,
    backup_access BOOLEAN NOT NULL DEFAULT false,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS credentials (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    password_hash TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Password lifecycle flags. Kept separate from credentials so existing installs
-- gain the columns additively without rewriting the credential table.
CREATE TABLE IF NOT EXISTS credential_flags (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    must_change BOOLEAN NOT NULL DEFAULT false,
    is_temporary BOOLEAN NOT NULL DEFAULT false,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS login_limits (
    key TEXT PRIMARY KEY,
    fails INTEGER NOT NULL DEFAULT 0,
    locked_until BIGINT NOT NULL DEFAULT 0,
    seen_at BIGINT NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);

-- ============================================================
-- PERMISSIONS
-- ============================================================
CREATE TABLE IF NOT EXISTS role_permissions (
    role TEXT NOT NULL,
    permission TEXT NOT NULL,
    PRIMARY KEY (role, permission)
);

-- ============================================================
-- ORGANIZATIONS
-- ============================================================
CREATE TABLE IF NOT EXISTS companies (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    code TEXT NOT NULL UNIQUE,
    type TEXT NOT NULL,
    office_category TEXT NOT NULL,
    location TEXT NOT NULL,
    address TEXT NOT NULL,
    phone TEXT NOT NULL,
    email TEXT NOT NULL,
    manager TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('Active','Inactive')),
    logo TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS departments (
    id TEXT PRIMARY KEY,
    company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    head TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('Active','Inactive')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_departments_company_id ON departments(company_id);

-- ============================================================
-- PEOPLE
-- ============================================================
CREATE TABLE IF NOT EXISTS employees (
    id TEXT PRIMARY KEY,
    emp_id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
    department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
    designation TEXT NOT NULL,
    joining_date DATE NOT NULL,
    phone TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    photo TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('Active','Inactive','Left')) DEFAULT 'Active',
    left_date DATE,
    clearance_note TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_employees_company_id ON employees(company_id);
CREATE INDEX IF NOT EXISTS idx_employees_department_id ON employees(department_id);
CREATE INDEX IF NOT EXISTS idx_employees_status ON employees(status);

CREATE TABLE IF NOT EXISTS employee_transfers (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    date DATE NOT NULL,
    from_company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
    from_dept_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
    to_company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
    to_dept_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
    by TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_employee_transfers_employee_id ON employee_transfers(employee_id);

-- ============================================================
-- VENDORS
-- ============================================================
CREATE TABLE IF NOT EXISTS vendors (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    contact TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    email TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('Active','Inactive')) DEFAULT 'Active',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================
-- PRODUCTS
-- ============================================================
DO $$ BEGIN CREATE TYPE item_type AS ENUM ('Consumable', 'Reusable Asset'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE audience_type AS ENUM ('General', 'Employee', 'Client', 'Guest', 'Event'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS products (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    item_type item_type NOT NULL DEFAULT 'Consumable',
    intended_for audience_type NOT NULL DEFAULT 'General',
    base_unit TEXT NOT NULL,
    pack_unit TEXT NOT NULL DEFAULT '',
    pack_size NUMERIC NOT NULL DEFAULT 0,
    unit_weight_kg NUMERIC NOT NULL DEFAULT 0,
    min_stock NUMERIC NOT NULL DEFAULT 0,
    unit_cost NUMERIC NOT NULL DEFAULT 0,
    vendor_id TEXT REFERENCES vendors(id) ON DELETE SET NULL,
    location TEXT NOT NULL DEFAULT '',
    image TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('Active','Inactive')) DEFAULT 'Active',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_products_vendor_id ON products(vendor_id);
CREATE INDEX IF NOT EXISTS idx_products_status ON products(status);

-- ============================================================
-- INVENTORY TRANSACTIONS - RECEIPTS (PURCHASE RECEIVING)
-- ============================================================
CREATE TABLE IF NOT EXISTS receipts (
    id TEXT PRIMARY KEY,
    no TEXT NOT NULL UNIQUE,
    date DATE NOT NULL,
    vendor_id TEXT NOT NULL REFERENCES vendors(id) ON DELETE RESTRICT,
    invoice_no TEXT NOT NULL DEFAULT '',
    challan_no TEXT NOT NULL,
    challan_image TEXT NOT NULL DEFAULT '',
    challan_file_id TEXT, -- reference to uploaded_files
    received_by TEXT NOT NULL,
    destination TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('Pending Approval','Received','Rejected')) DEFAULT 'Pending Approval',
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_receipts_vendor_id ON receipts(vendor_id);
CREATE INDEX IF NOT EXISTS idx_receipts_date ON receipts(date);
CREATE INDEX IF NOT EXISTS idx_receipts_status ON receipts(status);

CREATE TABLE IF NOT EXISTS receipt_lines (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid(),
    receipt_id TEXT NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    qty NUMERIC NOT NULL CHECK (qty > 0),
    unit_price NUMERIC NOT NULL CHECK (unit_price >= 0)
);

CREATE INDEX IF NOT EXISTS idx_receipt_lines_receipt_id ON receipt_lines(receipt_id);
CREATE INDEX IF NOT EXISTS idx_receipt_lines_product_id ON receipt_lines(product_id);

-- ============================================================
-- INVENTORY TRANSACTIONS - ISSUES (EMPLOYEE DISTRIBUTION)
-- ============================================================
DO $$ BEGIN CREATE TYPE recipient_type AS ENUM ('Employee','Department','Client','Guest','Other'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE usage_type AS ENUM ('Personal','Office','Gift'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE issue_status AS ENUM ('Pending Approval','Awaiting Acknowledgement','Completed','Rejected','Reversed'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE handover_type AS ENUM ('Direct','Intermediary'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS issues (
    id TEXT PRIMARY KEY,
    no TEXT NOT NULL UNIQUE,
    date DATE NOT NULL,
    recipient_type recipient_type NOT NULL,
    usage usage_type NOT NULL,
    employee_id TEXT REFERENCES employees(id) ON DELETE SET NULL,
    department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
    recipient_name TEXT NOT NULL DEFAULT '',
    recipient_org TEXT NOT NULL DEFAULT '',
    event TEXT NOT NULL DEFAULT '',
    purpose TEXT NOT NULL DEFAULT '',
    issued_by TEXT NOT NULL,
    handover handover_type NOT NULL DEFAULT 'Direct',
    intermediary TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    status issue_status NOT NULL DEFAULT 'Pending Approval',
    pin TEXT NOT NULL DEFAULT '',
    ack_at TIMESTAMPTZ,
    ack_by TEXT,
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_issues_employee_id ON issues(employee_id);
CREATE INDEX IF NOT EXISTS idx_issues_department_id ON issues(department_id);
CREATE INDEX IF NOT EXISTS idx_issues_status ON issues(status);
CREATE INDEX IF NOT EXISTS idx_issues_date ON issues(date);

CREATE TABLE IF NOT EXISTS issue_lines (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid(),
    issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    qty NUMERIC NOT NULL CHECK (qty > 0),
    unit_cost NUMERIC NOT NULL CHECK (unit_cost >= 0),
    returned_qty NUMERIC NOT NULL DEFAULT 0 CHECK (returned_qty >= 0),
    lost_qty NUMERIC NOT NULL DEFAULT 0 CHECK (lost_qty >= 0)
);

CREATE INDEX IF NOT EXISTS idx_issue_lines_issue_id ON issue_lines(issue_id);
CREATE INDEX IF NOT EXISTS idx_issue_lines_product_id ON issue_lines(product_id);

-- ============================================================
-- RETURNS (EMPLOYEE & VENDOR)
-- ============================================================
DO $$ BEGIN CREATE TYPE return_source AS ENUM ('Employee','Vendor'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE return_status AS ENUM ('Pending Approval','Pending Inspection','Completed','Returned to Vendor','Credited','Rejected'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE return_condition AS ENUM ('Good','Damaged','Lost','Defective','Wrong Item','Excess'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS returns (
    id TEXT PRIMARY KEY,
    no TEXT NOT NULL UNIQUE,
    date DATE NOT NULL,
    source return_source NOT NULL,
    employee_id TEXT REFERENCES employees(id) ON DELETE SET NULL,
    vendor_id TEXT REFERENCES vendors(id) ON DELETE SET NULL,
    receipt_id TEXT REFERENCES receipts(id) ON DELETE SET NULL,
    reason TEXT NOT NULL DEFAULT '',
    received_by TEXT NOT NULL,
    notes TEXT NOT NULL DEFAULT '',
    status return_status NOT NULL DEFAULT 'Pending Approval',
    credit_amount NUMERIC NOT NULL DEFAULT 0 CHECK (credit_amount >= 0),
    inspection TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_returns_employee_id ON returns(employee_id);
CREATE INDEX IF NOT EXISTS idx_returns_vendor_id ON returns(vendor_id);
CREATE INDEX IF NOT EXISTS idx_returns_receipt_id ON returns(receipt_id);
CREATE INDEX IF NOT EXISTS idx_returns_status ON returns(status);

CREATE TABLE IF NOT EXISTS return_lines (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid(),
    return_id TEXT NOT NULL REFERENCES returns(id) ON DELETE CASCADE,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    qty NUMERIC NOT NULL CHECK (qty > 0),
    condition return_condition NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_return_lines_return_id ON return_lines(return_id);
CREATE INDEX IF NOT EXISTS idx_return_lines_product_id ON return_lines(product_id);

CREATE TABLE IF NOT EXISTS return_allocs (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid(),
    return_line_id TEXT NOT NULL REFERENCES return_lines(id) ON DELETE CASCADE,
    issue_id TEXT NOT NULL REFERENCES issues(id) ON DELETE RESTRICT,
    line_idx INTEGER NOT NULL,
    qty NUMERIC NOT NULL CHECK (qty > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_return_allocs_return_line_id ON return_allocs(return_line_id);
CREATE INDEX IF NOT EXISTS idx_return_allocs_issue_id ON return_allocs(issue_id);

-- ============================================================
-- ADJUSTMENTS & DAMAGES
-- ============================================================
DO $$ BEGIN CREATE TYPE adj_kind AS ENUM ('Increase','Decrease','Damage','Loss'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS adjustments (
    id TEXT PRIMARY KEY,
    no TEXT NOT NULL UNIQUE,
    date DATE NOT NULL,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    kind adj_kind NOT NULL,
    qty NUMERIC NOT NULL CHECK (qty > 0),
    reason TEXT NOT NULL,
    by TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('Pending Approval','Applied','Rejected')) DEFAULT 'Pending Approval',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_adjustments_product_id ON adjustments(product_id);
CREATE INDEX IF NOT EXISTS idx_adjustments_status ON adjustments(status);

CREATE TABLE IF NOT EXISTS damages (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid(),
    date DATE NOT NULL,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    qty NUMERIC NOT NULL CHECK (qty > 0),
    kind TEXT NOT NULL CHECK (kind IN ('Damage','Loss')),
    source TEXT NOT NULL CHECK (source IN ('Stock','Employee Return','Employee Loss')),
    employee_id TEXT REFERENCES employees(id) ON DELETE SET NULL,
    reference TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '',
    by TEXT NOT NULL,
    value NUMERIC NOT NULL CHECK (value >= 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_damages_product_id ON damages(product_id);
CREATE INDEX IF NOT EXISTS idx_damages_date ON damages(date);
CREATE INDEX IF NOT EXISTS idx_damages_employee_id ON damages(employee_id);

-- ============================================================
-- ASSETS
-- ============================================================
DO $$ BEGIN CREATE TYPE asset_status AS ENUM ('In Store','Assigned','Under Repair','Disposed','Lost'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE holder_type AS ENUM ('None','Employee','Department'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS assets (
    id TEXT PRIMARY KEY,
    tag TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    category TEXT NOT NULL,
    serial TEXT NOT NULL DEFAULT '',
    vendor_id TEXT REFERENCES vendors(id) ON DELETE SET NULL,
    company_id TEXT REFERENCES companies(id) ON DELETE SET NULL,
    purchase_date DATE,
    warranty_until DATE,
    cost NUMERIC NOT NULL DEFAULT 0 CHECK (cost >= 0),
    condition TEXT NOT NULL DEFAULT '',
    status asset_status NOT NULL DEFAULT 'In Store',
    holder_type holder_type NOT NULL DEFAULT 'None',
    employee_id TEXT REFERENCES employees(id) ON DELETE SET NULL,
    department_id TEXT REFERENCES departments(id) ON DELETE SET NULL,
    image TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_assets_company_id ON assets(company_id);
CREATE INDEX IF NOT EXISTS idx_assets_employee_id ON assets(employee_id);
CREATE INDEX IF NOT EXISTS idx_assets_status ON assets(status);

CREATE TABLE IF NOT EXISTS asset_history (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid(),
    asset_id TEXT NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
    date TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    action TEXT NOT NULL,
    by TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    employee_id TEXT REFERENCES employees(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_asset_history_asset_id ON asset_history(asset_id);

-- ============================================================
-- APPROVALS
-- ============================================================
DO $$ BEGIN CREATE TYPE approval_kind AS ENUM ('receipt','issue','adjustment','vendorReturn','userDeactivate'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN CREATE TYPE approval_status AS ENUM ('Pending','Approved','Rejected'); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS approvals (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid(),
    kind approval_kind NOT NULL,
    ref_id TEXT NOT NULL,
    title TEXT NOT NULL,
    detail TEXT NOT NULL,
    requested_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    requested_by_name TEXT NOT NULL,
    requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    status approval_status NOT NULL DEFAULT 'Pending',
    decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    decided_at TIMESTAMPTZ,
    comment TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_approvals_kind ON approvals(kind);
CREATE INDEX IF NOT EXISTS idx_approvals_ref_id ON approvals(ref_id);
CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status);
CREATE INDEX IF NOT EXISTS idx_approvals_requested_by ON approvals(requested_by);

-- ============================================================
-- AUDIT LOG (append-only)
-- ============================================================
CREATE TABLE IF NOT EXISTS audit (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid(),
    at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    user_name TEXT NOT NULL,
    role TEXT NOT NULL,
    module TEXT NOT NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_at ON audit(at);
CREATE INDEX IF NOT EXISTS idx_audit_user_id ON audit(user_id);
CREATE INDEX IF NOT EXISTS idx_audit_module ON audit(module);

-- ============================================================
-- LEDGER (stock movements)
-- NOTE: the normalized tables below are retained for migration and reporting
-- compatibility only. The authoritative runtime state is the single JSON row
-- in app_state; saveState() does not maintain these tables, so callers must
-- not read stock or counters from them.
-- ============================================================
DO $$ BEGIN CREATE TYPE ledger_type AS ENUM (
    'Opening','Receive','Issue','Employee Return','Vendor Return','Adjustment','Damage','Loss','Reversal'
); EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS ledger (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid(),
    at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    date DATE NOT NULL,
    product_id TEXT NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    type ledger_type NOT NULL,
    qty NUMERIC NOT NULL,
    ref TEXT NOT NULL,
    party TEXT NOT NULL,
    by TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_ledger_product_id ON ledger(product_id);
CREATE INDEX IF NOT EXISTS idx_ledger_date ON ledger(date);
CREATE INDEX IF NOT EXISTS idx_ledger_type ON ledger(type);
CREATE INDEX IF NOT EXISTS idx_ledger_ref ON ledger(ref);

-- ============================================================
-- COUNTERS for document numbering
-- ============================================================
CREATE TABLE IF NOT EXISTS counters (
    prefix TEXT PRIMARY KEY,
    value INTEGER NOT NULL DEFAULT 0
);

-- ============================================================
-- SETTINGS (single row)
-- ============================================================
CREATE TABLE IF NOT EXISTS settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    approvals_receipt BOOLEAN NOT NULL DEFAULT false,
    approvals_issue BOOLEAN NOT NULL DEFAULT true,
    approvals_adjustment BOOLEAN NOT NULL DEFAULT true,
    approvals_vendor_return BOOLEAN NOT NULL DEFAULT true,
    approvals_user_deactivate BOOLEAN NOT NULL DEFAULT true,
    dead_stock_days INTEGER NOT NULL DEFAULT 60,
    backup_reminder_days INTEGER NOT NULL DEFAULT 7,
    last_backup_at TIMESTAMPTZ
);

-- ============================================================
-- UPLOADED FILES (challan copies, product images, etc.)
-- ============================================================
CREATE TABLE IF NOT EXISTS uploaded_files (
    id TEXT PRIMARY KEY DEFAULT gen_random_uuid(),
    original_name TEXT NOT NULL,
    stored_name TEXT NOT NULL UNIQUE,
    mime_type TEXT NOT NULL,
    size BIGINT NOT NULL CHECK (size >= 0),
    uploaded_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    receipt_id TEXT REFERENCES receipts(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_uploaded_files_receipt_id ON uploaded_files(receipt_id);
CREATE INDEX IF NOT EXISTS idx_uploaded_files_uploaded_by ON uploaded_files(uploaded_by);

-- ============================================================
-- APP STATE (for optimistic locking and migration tracking)
-- ============================================================
CREATE TABLE IF NOT EXISTS app_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    json JSONB NOT NULL,
    version BIGINT NOT NULL DEFAULT 1,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================
-- SETUP LOCK (first-run setup is closed once the first admin exists)
-- ============================================================
CREATE TABLE IF NOT EXISTS setup_lock (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ============================================================
-- ROW LEVEL SECURITY POLICIES (optional, for future)
-- ============================================================
-- ALTER TABLE users ENABLE ROW LEVEL SECURITY;
-- ALTER TABLE products ENABLE ROW LEVEL SECURITY;
-- etc.

-- ============================================================
-- HELPER FUNCTIONS
-- ============================================================

-- Generate a UUID v4
CREATE OR REPLACE FUNCTION gen_random_uuid_v4() RETURNS TEXT AS $$
BEGIN
    RETURN gen_random_uuid();
END;
$$ LANGUAGE plpgsql;

-- Generate document number (e.g., GRN-2025-0001)
CREATE OR REPLACE FUNCTION next_document_number(p_prefix TEXT) RETURNS TEXT AS $$
DECLARE
    v_next INTEGER;
    v_year INTEGER;
    v_result TEXT;
BEGIN
    v_year := EXTRACT(YEAR FROM NOW())::INTEGER;
    UPDATE counters SET value = value + 1 WHERE prefix = p_prefix RETURNING value INTO v_next;
    IF NOT FOUND THEN
        INSERT INTO counters (prefix, value) VALUES (p_prefix, 1) RETURNING value INTO v_next;
    END IF;
    RETURN p_prefix || '-' || v_year || '-' || LPAD(v_next::TEXT, 4, '0');
END;
$$ LANGUAGE plpgsql;

-- Safe JSON extraction helpers
CREATE OR REPLACE FUNCTION jsonb_get_text(p_json JSONB, p_path TEXT) RETURNS TEXT AS $$
BEGIN
    RETURN COALESCE(p_json #>> string_to_array(p_path, '.'), '');
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION jsonb_get_numeric(p_json JSONB, p_path TEXT) RETURNS NUMERIC AS $$
BEGIN
    RETURN COALESCE((p_json #>> string_to_array(p_path, '.'))::NUMERIC, 0);
END;
$$ LANGUAGE plpgsql;

-- Safe integer extraction
CREATE OR REPLACE FUNCTION jsonb_get_int(p_json JSONB, p_path TEXT) RETURNS INTEGER AS $$
BEGIN
    RETURN COALESCE((p_json #>> string_to_array(p_path, '.'))::INTEGER, 0);
END;
$$ LANGUAGE plpgsql;

-- ============================================================
-- SETUP RATE LIMIT STATE
-- ============================================================
CREATE TABLE IF NOT EXISTS setup_limits (
    key TEXT PRIMARY KEY,
    fails INTEGER NOT NULL DEFAULT 0,
    locked_until TIMESTAMPTZ,
    window_start TIMESTAMPTZ,
    requests INTEGER NOT NULL DEFAULT 0
);
`;

/* =========================================================
   TypeScript Types (matching inventory-ops.ts)
   ========================================================= */

export type Role = "Super Admin" | "Sub Admin" | "Manager" | "Receptionist";
export const ROLES: Role[] = ["Super Admin", "Sub Admin", "Manager", "Receptionist"];
export const RANK: Record<Role, number> = { "Super Admin": 0, "Sub Admin": 1, Manager: 2, Receptionist: 3 };

export const PERMS = [
  ["product.manage", "Manage products"],
  ["stock.receive", "Receive stock"],
  ["stock.issue", "Distribute products"],
  ["stock.adjust", "Adjust / damage / loss / stock take"],
  ["return.manage", "Handle returns"],
  ["vendor.manage", "Manage vendors"],
  ["employee.manage", "Manage employees"],
  ["company.manage", "Manage companies"],
  ["asset.manage", "Manage assets"],
  ["approve", "Approve requests"],
  ["report.view", "View reports"],
  ["user.manage", "Manage users"],
  ["audit.view", "View audit log"],
] as const;
export type Perm = (typeof PERMS)[number][0] | "backup";

export type ActiveState = "Active" | "Inactive";
/** "Office" is the current UI value; the others remain valid for saved data. */
export type OfficeCategory = "Office" | "Corporate Office" | "Sales Office" | "Warehouse" | "Other";

export type AppUser = {
  id: string; name: string; role: Role; employeeId: string; active: boolean;
  backupAccess: boolean; createdBy: string; createdAt: string;
};

export type Company = {
  id: string; name: string; code: string; type: string; officeCategory: OfficeCategory; location: string;
  address: string; phone: string; email: string; manager: string; status: ActiveState; logo: string;
  createdAt: string; updatedAt: string;
  /** Designations used at this company. Absent on offices saved before designations existed. */
  designations?: string[];
};

export type Department = { id: string; companyId: string; code: string; name: string; head: string; status: ActiveState };

export type Transfer = {
  date: string; fromCompanyId: string; fromDeptId: string; toCompanyId: string; toDeptId: string; by: string; note: string;
};

export type Employee = {
  id: string; empId: string; name: string; companyId: string; departmentId: string; designation: string;
  joiningDate: string; phone: string; email: string; photo: string; status: "Active" | "Inactive" | "Left";
  leftDate: string; clearanceNote: string; transfers: Transfer[];
};

export type Vendor = {
  id: string; name: string; contact: string; phone: string; email: string; address: string; notes: string; status: ActiveState;
};

export type ItemType = "Consumable" | "Reusable Asset";
export type Audience = "General" | "Employee" | "Client" | "Guest" | "Event";

export type Product = {
  id: string; code: string; name: string; category: string; itemType: ItemType; intendedFor: Audience;
  baseUnit: string; packUnit: string; packSize: number; unitWeightKg: number; minStock: number; unitCost: number;
  vendorId: string; location: string; image: string; status: ActiveState; createdAt: string;
};

export type ReceiptLine = { productId: string; qty: number; unitPrice: number };
export type Receipt = {
  id: string; no: string; date: string; vendorId: string; invoiceNo: string; challanNo: string; challanImage: string;
  receivedBy: string; destination: string; notes: string; lines: ReceiptLine[];
  status: "Pending Approval" | "Received" | "Rejected"; createdBy: string;
};

export type RecipientType = "Employee" | "Department" | "Client" | "Guest" | "Other";
export type Usage = "Personal" | "Office" | "Gift";
export type IssueLine = { productId: string; qty: number; unitCost: number; returnedQty: number; lostQty: number };
export type IssueStatus = "Pending Approval" | "Awaiting Acknowledgement" | "Completed" | "Rejected" | "Reversed";
export type Issue = {
  id: string; no: string; date: string; recipientType: RecipientType; usage: Usage; employeeId: string; departmentId: string;
  recipientName: string; recipientOrg: string; event: string; purpose: string; lines: IssueLine[]; issuedBy: string;
  handover: "Direct" | "Intermediary"; intermediary: string; notes: string; status: IssueStatus; pin: string;
  ackAt: string; ackBy: string; createdBy: string;
};

export type Alloc = { issueId: string; idx: number; qty: number };
export type ReturnLine = { productId: string; qty: number; condition: string; alloc: Alloc[] };
export type ReturnStatus = "Pending Approval" | "Pending Inspection" | "Completed" | "Returned to Vendor" | "Credited" | "Rejected";
export type ReturnDoc = {
  id: string; no: string; date: string; source: "Employee" | "Vendor"; employeeId: string; vendorId: string; receiptId: string;
  lines: ReturnLine[]; reason: string; receivedBy: string; notes: string; status: ReturnStatus; creditAmount: number;
  inspection: string; createdBy: string;
};

export type AdjKind = "Increase" | "Decrease" | "Damage" | "Loss";
export type Adjustment = {
  id: string; no: string; date: string; productId: string; kind: AdjKind; qty: number; reason: string; by: string;
  status: "Pending Approval" | "Applied" | "Rejected";
};

export type Damage = {
  id: string; date: string; productId: string; qty: number; kind: "Damage" | "Loss";
  source: "Stock" | "Employee Return" | "Employee Loss"; employeeId: string; reference: string; reason: string; by: string; value: number;
};

export type AssetStatus = "In Store" | "Assigned" | "Under Repair" | "Disposed" | "Lost";
export type Asset = {
  id: string; tag: string; name: string; category: string; serial: string; vendorId: string; companyId: string;
  purchaseDate: string; warrantyUntil: string; cost: number; condition: string; status: AssetStatus;
  holderType: "None" | "Employee" | "Department" | "Person"; employeeId: string; departmentId: string; image: string; notes: string; holderName?: string;
  history: { date: string; action: string; by: string; note: string; employeeId: string; fromHolder?: string; toHolder?: string; condition?: string; discrepancy?: boolean }[];
  verification?: { at: string; by: string; result: "Matched" | "Discrepancy"; note: string; condition?: string };
  discrepancy?: boolean;
  createdAt?: string; updatedAt?: string;
};

export type ApprovalKind = "receipt" | "issue" | "adjustment" | "vendorReturn" | "userDeactivate";
export type Approval = {
  id: string; kind: ApprovalKind; refId: string; title: string; detail: string; requestedBy: string; requestedByName: string;
  requestedAt: string; status: "Pending" | "Approved" | "Rejected" | "Completed"; decidedBy: string; decidedAt: string; comment: string;
};

export type AuditEntry = {
  id: string; at: string; userId: string; userName: string; role: string; module: string; action: string; detail: string;
};

export type LedgerType =
  | "Opening" | "Receive" | "Issue" | "Employee Return" | "Vendor Return" | "Adjustment" | "Damage" | "Loss" | "Reversal";

export type LedgerEntry = {
  id: string; at: string; date: string; productId: string; type: LedgerType; qty: number; ref: string;
  party: string; by: string; note: string;
};

export type Settings = {
  approvals: Record<ApprovalKind, boolean>;
  deadStockDays: number;
  backupReminderDays: number;
  lastBackupAt: string;
};

export type Db = {
  users: AppUser[]; perms: Record<Role, Perm[]>; companies: Company[]; departments: Department[]; employees: Employee[];
  vendors: Vendor[]; products: Product[]; receipts: Receipt[]; issues: Issue[]; returns: ReturnDoc[];
  adjustments: Adjustment[]; damages: Damage[]; assets: Asset[]; ledger: LedgerEntry[]; approvals: Approval[];
  audit: AuditEntry[]; counters: Record<string, number>; settings: Settings;
};

export type Result = { db: Db; error?: string; message?: string };

export type Ctx = {
  db: Db;
  user: AppUser;
  stock: Record<string, number>;
  can: (p: Perm) => boolean;
  run: (fn: (d: Db) => Result, audit?: { module: string; action: string; detail: string }) => boolean;
  notify: (msg: string, tone?: "ok" | "error") => void;
  flush?: () => Promise<void>;
};

/* =========================================================
   PostgreSQL Database Client
   ========================================================= */

export const query = async (text: string, params: readonly unknown[] = []): Promise<pg.QueryResult> => {
  const client = await getPool().connect();
  try {
    return await client.query(text, [...params]);
  } finally {
    client.release();
  }
};

export const queryOne = async <T extends object>(text: string, params: readonly unknown[] = []): Promise<T | null> => {
  const result = await query(text, params);
  const row: unknown = result.rows[0];
  return typeof row === "object" && row !== null ? row as T : null;
};

export const queryMany = async <T extends object>(text: string, params: readonly unknown[] = []): Promise<T[]> => {
  const result = await query(text, params);
  return result.rows.filter((row): row is T => typeof row === "object" && row !== null);
};

export const transaction = async <T>(callback: (client: pg.PoolClient) => Promise<T>): Promise<T> => {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    try {
      const result = await callback(client);
      await client.query("COMMIT");
      return result;
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    }
  } finally {
    client.release();
  }
};

/* =========================================================
   Schema Initialization
   ========================================================= */

let schemaInitialized = false;

export async function initializeSchema(): Promise<void> {
  if (schemaInitialized) return;

  const client = await pool.connect();
  try {
    // Serialize schema initialization across concurrent processes and keep all
    // DDL plus the migration ledger write atomic. A transaction-scoped advisory
    // lock is released automatically on commit or rollback, including crashes.
    await client.query("BEGIN");
    try {
      await client.query("SELECT pg_advisory_xact_lock(1215306752, 1)");
      await client.query(SCHEMA_SQL);
      await runPgMigrations(client);
      await client.query("COMMIT");
      schemaInitialized = true;
    } catch (error) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve the original initialization error.
      }
      throw error;
    }
  } finally {
    client.release();
  }
}

/* =========================================================
   State Management (replaces loadState/saveState)
   ========================================================= */

export type StoredUser = {
  id: string; name: string; role: string; active: boolean; backupAccess: boolean;
  username?: string; email?: string;
};

export interface AppState {
  json: string;
  version: number;
}

export async function loadState(): Promise<{ json: string; version: number } | null> {
  const row = await queryOne<{ json: unknown; version: number }>("SELECT json, version FROM app_state WHERE id = 1");
  if (!row) return null;
  const json = typeof row.json === "string" ? row.json : JSON.stringify(row.json);
  return { json, version: Number(row.version) };
}

export type SaveOutcome =
  | { ok: true; state: string; version: number }
  | { ok: false; state: string; version: number }
  | { ok: false; state: null; version: null };

export type AttachmentMetadata = {
  id: string;
  originalName: string;
  storedName: string;
  mimeType: string;
  size: number;
  uploadedBy: string;
  uploadedAt: string;
  receiptId: string | null;
};

type PgClient = pg.PoolClient | pg.Pool;

async function syncUsersFromStateJson(client: PgClient, json: string): Promise<void> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return;
  }
  const users = (parsed as { users?: unknown })?.users;
  if (!Array.isArray(users)) return;
  for (const u of users) {
    if (!u || typeof u !== "object" || Array.isArray(u)) continue;
    const r = u as Record<string, unknown>;
    const id = typeof r.id === "string" ? r.id : "";
    if (!id) continue;
    const name = typeof r.name === "string" ? r.name : "";
    const role = typeof r.role === "string" ? r.role : "Receptionist";
    const employeeId = typeof r.employeeId === "string" && r.employeeId ? r.employeeId : null;
    const active = r.active !== false;
    const backupAccess = r.backupAccess === true;
    const createdBy = typeof r.createdBy === "string" ? r.createdBy : "System";
    const createdAt = typeof r.createdAt === "string" ? r.createdAt : new Date().toISOString();
    await client.query(
      `INSERT INTO users (id, name, role, employee_id, active, backup_access, created_by, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         role = EXCLUDED.role,
         employee_id = EXCLUDED.employee_id,
         active = EXCLUDED.active,
         backup_access = EXCLUDED.backup_access,
         created_by = EXCLUDED.created_by,
         created_at = EXCLUDED.created_at`,
      [id, name, role, employeeId, active, backupAccess, createdBy, createdAt],
    );
  }
}

async function upsertAttachmentMetadata(client: PgClient, file: AttachmentMetadata): Promise<void> {
  await client.query(
    `INSERT INTO uploaded_files (id, original_name, stored_name, mime_type, size, uploaded_by, uploaded_at, receipt_id, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$7)
     ON CONFLICT (id) DO UPDATE SET original_name=EXCLUDED.original_name, stored_name=EXCLUDED.stored_name,
       mime_type=EXCLUDED.mime_type, size=EXCLUDED.size, uploaded_by=EXCLUDED.uploaded_by,
       uploaded_at=EXCLUDED.uploaded_at, receipt_id=EXCLUDED.receipt_id, created_at=EXCLUDED.created_at`,
    [file.id, file.originalName, file.storedName, file.mimeType, file.size, file.uploadedBy, file.uploadedAt, file.receiptId],
  );
}

type SaveStateOptions = {
  transform?: StateTransform;
  /** Restored attachment rows. Written in the SAME transaction as app_state. */
  attachmentMetadata?: AttachmentMetadata[];
};

async function saveStateCore(json: string, expectedVersion: ExpectedVersion, options: SaveStateOptions = {}): Promise<SaveOutcome> {
  return await transaction(async (client) => {
    // Lock the singleton row for the whole transaction. Without FOR UPDATE,
    // two saves carrying the same expected version can both pass the JS
    // comparison and the second one overwrites version+1, silently dropping
    // the first writer's stock movements.
    const row = await client.query(
      "SELECT json, version FROM app_state WHERE id = 1 FOR UPDATE"
    );
    const now = new Date().toISOString();

    if (!row.rows[0]) {
      if (expectedVersion !== null && expectedVersion !== "latest") return { ok: false, state: null, version: null };
      const seeded = options.transform ? options.transform(json) : json;
      await client.query(
        "INSERT INTO app_state (id, json, version, updated_at) VALUES (1, $1, 1, $2)",
        [seeded, now]
      );
      await syncUsersFromStateJson(client, seeded);
      for (const file of options.attachmentMetadata ?? []) await upsertAttachmentMetadata(client, file);
      return { ok: true, state: seeded, version: 1 };
    }

    // PostgreSQL returns bigint as a string; the CAS comparison must be
    // numeric, otherwise every real save conflicts (1 !== "1").
    const serverVersion = Number(row.rows[0].version);
    const authoritativeJson = typeof row.rows[0].json === "string"
      ? row.rows[0].json
      : JSON.stringify(row.rows[0].json);
    if (expectedVersion !== "latest" && expectedVersion !== serverVersion) {
      return { ok: false, state: authoritativeJson, version: serverVersion };
    }

    const finalJson = options.transform ? options.transform(authoritativeJson) : json;
    // Only server-owned "latest" actions are idempotent.
    // Ordinary optimistic saves must still advance the version.
    if (expectedVersion === "latest" && finalJson === authoritativeJson) {
      for (const file of options.attachmentMetadata ?? []) await upsertAttachmentMetadata(client, file);
      return { ok: true, state: authoritativeJson, version: serverVersion };
    }

    const next = serverVersion + 1;
    const updated = await client.query(
      "UPDATE app_state SET json = $1, version = $2, updated_at = $3 WHERE id = 1 AND version = $4",
      [finalJson, next, now, serverVersion]
    );
    if (updated.rowCount !== 1) {
      // Defensive: the locked read above makes this unreachable, but never
      // report success for a write that did not land.
      const current = await client.query("SELECT json, version FROM app_state WHERE id = 1");
      const authoritativeJson = typeof current.rows[0]?.json === "string"
        ? current.rows[0].json
        : JSON.stringify(current.rows[0]?.json ?? "");
      return { ok: false, state: authoritativeJson, version: Number(current.rows[0]?.version ?? 0) };
    }
    await syncUsersFromStateJson(client, finalJson);
    for (const file of options.attachmentMetadata ?? []) await upsertAttachmentMetadata(client, file);
    return { ok: true, state: finalJson, version: next };
  });
}

export async function saveState(json: string, expectedVersion: ExpectedVersion, transform?: StateTransform): Promise<SaveOutcome> {
  return await saveStateCore(json, expectedVersion, { transform });
}

/**
 * Restore path only: the application state and attachment metadata must commit
 * together. A dangling or conflicting metadata row rolls the state version
 * back instead of leaving attachments permanently 404 after a partial commit.
 */
export async function saveStateWithAttachmentMetadata(
  json: string,
  expectedVersion: ExpectedVersion,
  attachmentMetadata: AttachmentMetadata[],
): Promise<SaveOutcome> {
  return await saveStateCore(json, expectedVersion, { attachmentMetadata });
}

export async function initializeAppState(seedJson: string): Promise<void> {
  const row = await queryOne("SELECT id FROM app_state WHERE id = 1");
  if (!row) {
    const now = new Date().toISOString();
    await query(
      "INSERT INTO app_state (id, json, version, updated_at) VALUES (1, $1, 1, $2)",
      [seedJson, now]
    );
  }
}

export async function upsertState(json: string, version: number = 1): Promise<void> {
  const now = new Date().toISOString();
  const existing = await queryOne("SELECT id FROM app_state WHERE id = 1");
  if (existing) {
    await query(
      "UPDATE app_state SET json = $1, version = $2, updated_at = $3 WHERE id = 1",
      [json, version, now]
    );
  } else {
    await query(
      "INSERT INTO app_state (id, json, version, updated_at) VALUES (1, $1, 1, $2)",
      [json, now]
    );
  }
}

/* =========================================================
   User / Auth Helpers
   ========================================================= */

export async function readUsers(): Promise<StoredUser[]> {
  const state = await loadState();
  if (!state) return [];
  try {
    const parsed = JSON.parse(state.json) as { users?: StoredUser[] };
    return Array.isArray(parsed.users) ? parsed.users : [];
  } catch {
    return [];
  }
}

export async function getUserById(id: string): Promise<StoredUser | null> {
  const users = await readUsers();
  return users.find((u) => u.id === id) ?? null;
}

export async function setPassword(
  userId: string,
  passwordHash: string,
  options: { temporary?: boolean } = {},
): Promise<void> {
  const temporary = options.temporary ?? true;
  await transaction(async (client) => {
    await client.query(
      `INSERT INTO credentials (user_id, password_hash) VALUES ($1, $2)
       ON CONFLICT (user_id) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
      [userId, passwordHash]
    );
    if (temporary) {
      await client.query(
        `INSERT INTO credential_flags (user_id, must_change, is_temporary, updated_at)
         VALUES ($1, true, true, NOW())
         ON CONFLICT (user_id) DO UPDATE SET must_change = true, is_temporary = true, updated_at = NOW()`,
        [userId]
      );
    } else {
      await client.query("DELETE FROM credential_flags WHERE user_id = $1", [userId]);
    }
    await client.query("DELETE FROM sessions WHERE user_id = $1", [userId]);
  });
}

/** Revokes every active session for a user (password reset, deactivation, recovery). */
export async function revokeUserSessions(userId: string): Promise<void> {
  await query("DELETE FROM sessions WHERE user_id = $1", [userId]);
}

export async function getCredentialState(userId: string): Promise<{
  passwordHash: string;
  mustChange: boolean;
  isTemporary: boolean;
} | null> {
  const row = await queryOne<{
    password_hash: string;
    must_change: boolean;
    is_temporary: boolean;
  }>(
    `SELECT c.password_hash,
            COALESCE(f.must_change, false) AS must_change,
            COALESCE(f.is_temporary, false) AS is_temporary
     FROM credentials c
     LEFT JOIN credential_flags f ON f.user_id = c.user_id
     WHERE c.user_id = $1`,
    [userId]
  );
  if (!row) return null;
  return {
    passwordHash: row.password_hash,
    mustChange: row.must_change === true,
    isTemporary: row.is_temporary === true,
  };
}

export async function getLoginLimit(key: string): Promise<{ fails: number; lockedUntil: number; seenAt: number } | null> {
  const row = await queryOne<{ fails: number; locked_until: string | number; seen_at: string | number }>(
    "SELECT fails, locked_until, seen_at FROM login_limits WHERE key = $1",
    [key]
  );
  if (!row) return null;
  return {
    fails: Number(row.fails),
    lockedUntil: Number(row.locked_until),
    seenAt: Number(row.seen_at),
  };
}

export async function setLoginLimit(
  key: string,
  fails: number,
  lockedUntil: number,
  seenAt: number,
): Promise<void> {
  await query(
    `INSERT INTO login_limits (key, fails, locked_until, seen_at) VALUES ($1, $2, $3, $4)
     ON CONFLICT (key) DO UPDATE SET fails = EXCLUDED.fails, locked_until = EXCLUDED.locked_until, seen_at = EXCLUDED.seen_at`,
    [key, fails, lockedUntil, seenAt]
  );
}

/**
 * Atomically increments a hashed login-failure counter. A read-modify-write in
 * the route let concurrent attempts all observe the same stale count and race
 * past the lockout threshold; this upsert does the increment in one statement.
 */
export async function incrementLoginLimit(
  key: string,
  now: number,
  maxFails: number,
  lockMs: number,
  ttlMs: number,
): Promise<{ fails: number; lockedUntil: number }> {
  const row = await queryOne<{ fails: number; locked_until: string | number }>(
    `INSERT INTO login_limits (key, fails, locked_until, seen_at)
     VALUES ($1, 1, CASE WHEN 1 >= $2::int THEN $3::bigint ELSE 0::bigint END, $4::bigint)
     ON CONFLICT (key) DO UPDATE SET
       fails = CASE WHEN login_limits.seen_at < $5::bigint THEN 1 ELSE login_limits.fails + 1 END,
       locked_until = CASE
         WHEN (CASE WHEN login_limits.seen_at < $5::bigint THEN 1 ELSE login_limits.fails + 1 END) >= $2::int THEN $3::bigint
         ELSE 0::bigint
       END,
       seen_at = $4::bigint
     RETURNING fails, locked_until`,
    [key, maxFails, now + lockMs, now, now - ttlMs],
  );
  return {
    fails: Number(row?.fails ?? 1),
    lockedUntil: Number(row?.locked_until ?? 0),
  };
}

export async function verifyPassword(userId: string, password: string): Promise<boolean> {
  const row = await queryOne<{ password_hash: string }>(
    "SELECT password_hash FROM credentials WHERE user_id = $1",
    [userId]
  );
  if (!row) return false;
  return verifyPasswordHash(password, row.password_hash);
}

/* =========================================================
   Session Management
   ========================================================= */

export async function startSession(userId: string): Promise<string> {
  const token = crypto.randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + 7 * 86400000);
  
  await query(
    "DELETE FROM sessions WHERE expires_at < NOW()"
  );
  
  await query(
    "INSERT INTO sessions (token, user_id, expires_at) VALUES ($1, $2, $3)",
    [token, userId, expiresAt]
  );
  
  return token;
}

export async function endSession(token: string): Promise<void> {
  await query("DELETE FROM sessions WHERE token = $1", [token]);
}

export async function sessionUser(token: string): Promise<StoredUser | null> {
  const row = await queryOne<{ user_id: string; expires_at: Date }>(
    "SELECT user_id, expires_at FROM sessions WHERE token = $1 AND expires_at > NOW()",
    [token]
  );
  if (!row) return null;
  const users = await readUsers();
  return users.find((user) => user.id === row.user_id && user.active) ?? null;
}

/* =========================================================
   Generic CRUD Helpers (for per-table access)
   ========================================================= */

function toCamel(str: string): string {
  return str.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
}

function camelizeRow<T extends object>(row: Record<string, unknown>): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (k.startsWith("_")) continue;
    const camel = toCamel(k);
    out[camel] = v;
  }
  return out as T;
}

const PG_TABLE_ALLOWLIST = new Set([
  "companies", "departments", "employees", "vendors", "products",
  "receipts", "receipt_lines", "issues", "issue_lines",
  "returns", "return_lines", "return_allocs",
  "adjustments", "damages", "assets", "asset_history",
  "approvals", "audit", "ledger",
  "counters", "settings", "uploaded_files", "users",
  "sessions", "permissions",
]);

function assertAllowedPgTable(table: string): void {
  if (!PG_TABLE_ALLOWLIST.has(table)) {
    throw new Error(`Table not allowed: ${table}`);
  }
}

export async function getTable<T extends object = Record<string, unknown>>(table: string): Promise<T[]> {
  assertAllowedPgTable(table);
  const rows = await queryMany<Record<string, unknown>>(`SELECT * FROM ${table}`);
  return rows.map((row) => camelizeRow<T>(row));
}



/* =========================================================
   State Reconstruction (for loading full app state)
   ========================================================= */

interface PermissionRow {
  role: Role;
  permission: Perm;
}

interface CounterRow {
  prefix: string;
  value: number;
}

interface SettingsRow {
  approvals_receipt: boolean;
  approvals_issue: boolean;
  approvals_adjustment: boolean;
  approvals_vendor_return: boolean;
  approvals_user_deactivate: boolean;
  dead_stock_days: number;
  backup_reminder_days: number;
  last_backup_at: Date | string | null;
}

interface PostgresUserRow {
  id: string;
  name: string;
  role: Role;
  employee_id: string | null;
  active: boolean;
  backup_access: boolean;
  created_by: string;
  created_at: Date | string;
}

/**
 * Legacy normalized-table loader. The running app does NOT use this: counts
 * and stock are authoritative only in app_state JSON. Kept solely for old
 * migration/reporting tooling; do not use it for operational decisions.
 */
export async function loadFullState(): Promise<Db> {
  const [
    userRows,
    permissionRows,
    counterRows,
  ] = await Promise.all([
    queryMany<PostgresUserRow>("SELECT * FROM users ORDER BY created_at"),
    queryMany<PermissionRow>("SELECT role, permission FROM role_permissions"),
    queryMany<CounterRow>("SELECT prefix, value FROM counters"),
  ]);

  const permMap: Record<Role, Perm[]> = { "Super Admin": [], "Sub Admin": [], Manager: [], Receptionist: [] };
  for (const permissionRow of permissionRows) {
    permMap[permissionRow.role].push(permissionRow.permission);
  }

  const counters: Record<string, number> = {};
  for (const counterRow of counterRows) counters[counterRow.prefix] = Number(counterRow.value);

  const settingsRow = await queryOne<SettingsRow>("SELECT * FROM settings WHERE id = 1");
  const appSettings: Settings = settingsRow ? {
    approvals: {
      receipt: settingsRow.approvals_receipt,
      issue: settingsRow.approvals_issue,
      adjustment: settingsRow.approvals_adjustment,
      vendorReturn: settingsRow.approvals_vendor_return,
      userDeactivate: settingsRow.approvals_user_deactivate,
    },
    deadStockDays: Number(settingsRow.dead_stock_days),
    backupReminderDays: Number(settingsRow.backup_reminder_days),
    lastBackupAt: settingsRow.last_backup_at
      ? new Date(settingsRow.last_backup_at).toISOString()
      : "",
  } : {
    approvals: { receipt: false, issue: true, adjustment: true, vendorReturn: true, userDeactivate: true },
    deadStockDays: 60,
    backupReminderDays: 7,
    lastBackupAt: "",
  };

  const users: AppUser[] = userRows.map((row) => ({
    id: row.id,
    name: row.name,
    role: row.role,
    employeeId: row.employee_id ?? "",
    active: row.active,
    backupAccess: row.backup_access,
    createdBy: row.created_by,
    createdAt: new Date(row.created_at).toISOString(),
  }));

  return {
    users,
    perms: permMap,
    companies: await getTable<Company>("companies"),
    departments: await getTable<Department>("departments"),
    employees: await getTable<Employee>("employees"),
    vendors: await getTable<Vendor>("vendors"),
    products: await getTable<Product>("products"),
    receipts: await getTable<Receipt>("receipts"),
    issues: await getTable<Issue>("issues"),
    returns: await getTable<ReturnDoc>("returns"),
    adjustments: await getTable<Adjustment>("adjustments"),
    damages: await getTable<Damage>("damages"),
    assets: await getTable<Asset>("assets"),
    ledger: await getTable<LedgerEntry>("ledger"),
    approvals: await getTable<Approval>("approvals"),
    audit: await getTable<AuditEntry>("audit"),
    counters,
    settings: appSettings,
  };
}

/* =========================================================
   Uploaded Files
   ========================================================= */

export interface StoredFile {
  id: string;
  originalName: string;
  storedName: string;
  mimeType: string;
  size: number;
  uploadedBy: string;
  uploadedAt: string;
  receiptId?: string;
}

export async function storeFile(
  buffer: Buffer,
  originalName: string,
  uploadedBy: string,
  receiptId?: string
): Promise<{ ok: true; file: StoredFile } | { ok: false; error: string }> {
  const ext = path.extname(originalName).toLowerCase();
  const storedName = `${crypto.randomUUID()}${ext}`;
  const filePath = filePathFor(storedName);

  // Ensure upload directory exists in configured (IMS_UPLOAD_DIR-aware) location.
  await fs.promises.mkdir(UPLOAD_DIR, { recursive: true });
  await fs.promises.writeFile(filePath, buffer);

  const mimeType = detectMimeType(buffer);
  if (!mimeType) {
    await fs.promises.unlink(filePath).catch(() => {});
    return { ok: false, error: "Invalid or unsupported file type." };
  }

  const maxSizeMB = mimeType === "application/pdf" ? 1.5 : 5;
  if (buffer.length > maxSizeMB * 1024 * 1024) {
    await fs.promises.unlink(filePath).catch(() => {});
    return { ok: false, error: `File must be smaller than ${maxSizeMB} MB.` };
  }

  const file: StoredFile = {
    id: crypto.randomUUID(),
    originalName: originalName.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/\.\./g, "_"),
    storedName,
    mimeType,
    size: buffer.length,
    uploadedBy,
    uploadedAt: new Date().toISOString(),
    ...(receiptId ? { receiptId } : {}),
  };

  try {
    await query(
      `INSERT INTO uploaded_files (id, original_name, stored_name, mime_type, size, uploaded_by, uploaded_at, receipt_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [file.id, file.originalName, file.storedName, file.mimeType, file.size, file.uploadedBy, file.uploadedAt, file.receiptId ?? null, file.uploadedAt],
    );
  } catch {
    await fs.promises.unlink(filePath).catch(() => {});
    return { ok: false, error: "Failed to record file metadata." };
  }

  return { ok: true, file };
}

export async function getFileMeta(fileId: string): Promise<StoredFile | null> {
  type FileRow = {
    id: string; original_name: string; stored_name: string; mime_type: string;
    size: number; uploaded_by: string; uploaded_at: string; receipt_id: string | null;
  };
  const row = await queryOne<FileRow>(`SELECT id, original_name, stored_name, mime_type, size, uploaded_by, uploaded_at, receipt_id FROM uploaded_files WHERE id = $1`, [fileId]);
  if (!row) return null;
  return {
    id: row.id,
    originalName: row.original_name,
    storedName: row.stored_name,
    mimeType: row.mime_type,
    size: row.size,
    uploadedBy: row.uploaded_by,
    uploadedAt: row.uploaded_at,
    ...(row.receipt_id ? { receiptId: row.receipt_id } : {}),
  };
}

export async function getFile(fileId: string): Promise<{ file: StoredFile; filePath: string } | null> {
  type FileRow = {
    id: string;
    original_name: string;
    stored_name: string;
    mime_type: string;
    size: number;
    uploaded_by: string;
    uploaded_at: string;
    receipt_id: string | null;
  };
  const row = await queryOne<FileRow>(
    `SELECT id, original_name, stored_name, mime_type, size, uploaded_by, uploaded_at, receipt_id
     FROM uploaded_files WHERE id = $1`,
    [fileId]
  );
  
  if (!row) return null;
  
  const filePath = filePathFor(row.stored_name);
  if (!fs.existsSync(filePath)) return null;
  
  return {
    file: {
      id: row.id,
      originalName: row.original_name,
      storedName: row.stored_name,
      mimeType: row.mime_type,
      size: row.size,
      uploadedBy: row.uploaded_by,
      uploadedAt: row.uploaded_at,
      ...(row.receipt_id ? { receiptId: row.receipt_id } : {}),
    },
    filePath
  };
}

export async function deleteFile(fileId: string): Promise<boolean> {
  const result = await getFile(fileId);
  if (!result) return false;
  
  try {
    await fs.promises.unlink(result.filePath);
  } catch {
    // File may already be gone
  }
  
  try {
    await query("DELETE FROM uploaded_files WHERE id = $1", [fileId]);
  } catch {
    return false;
  }
  
  return true;
}

export async function listFiles(receiptId?: string): Promise<StoredFile[]> {
  type FileRow = {
    id: string; original_name: string; stored_name: string; mime_type: string;
    size: number; uploaded_by: string; uploaded_at: string; receipt_id: string | null;
  };
  const rows = receiptId
    ? await queryMany<FileRow>(
        `SELECT id, original_name, stored_name, mime_type, size, uploaded_by, uploaded_at, receipt_id
         FROM uploaded_files WHERE receipt_id = $1 ORDER BY uploaded_at DESC`,
        [receiptId]
      )
    : await queryMany<FileRow>(
        `SELECT id, original_name, stored_name, mime_type, size, uploaded_by, uploaded_at, receipt_id
         FROM uploaded_files ORDER BY uploaded_at DESC`
      );
  return rows.map((row) => ({
    id: row.id,
    originalName: row.original_name,
    storedName: row.stored_name,
    mimeType: row.mime_type,
    size: Number(row.size),
    uploadedBy: row.uploaded_by,
    uploadedAt: row.uploaded_at,
    ...(row.receipt_id ? { receiptId: row.receipt_id } : {}),
  }));
}

function detectMimeType(buffer: Buffer): string | null {
  const MAGIC_BYTES: Record<string, Buffer[]> = {
    "image/png": [Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
    "image/jpeg": [Buffer.from([0xff, 0xd8, 0xff])],
    "application/pdf": [Buffer.from([0x25, 0x50, 0x44, 0x46])],
  };

  // RIFF bytes 4-7 carry the variable file size, so WebP needs a wildcard check.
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

export function isFileId(value: string): boolean {
  return /^[0-9a-fA-F-]{36}$/.test(value);
}

/* =========================================================
   Orphan Upload Detection & Cleanup
   ========================================================= */

export async function detectOrphanUploads(): Promise<{
  orphanedMetadata: StoredFile[];
  orphanedFiles: string[];
}> {
  const orphanedMetadata: StoredFile[] = [];
  const orphanedFiles: string[] = [];

  // Load state JSON to check if referenced receipts exist
  let stateJson: string | null = null;
  try {
    const state = await loadState();
    if (state) stateJson = state.json;
  } catch {
    // If DB is unavailable, skip metadata detection
  }

  const validReceiptIds = new Set<string>();
  if (stateJson) {
    try {
      const parsed = JSON.parse(stateJson) as { receipts?: Array<{ id?: unknown }> };
      if (Array.isArray(parsed.receipts)) {
        for (const receipt of parsed.receipts) {
          if (typeof receipt.id === "string") validReceiptIds.add(receipt.id);
        }
      }
    } catch {
      // ignore parse errors
    }
  }

  try {
    type OrphanRow = {
      id: string; original_name: string; stored_name: string; mime_type: string;
      size: number; uploaded_by: string; uploaded_at: string; receipt_id: string;
    };
    const rows = await queryMany<OrphanRow>(
      `SELECT id, original_name, stored_name, mime_type, size, uploaded_by, uploaded_at, receipt_id, created_at
       FROM uploaded_files WHERE receipt_id IS NOT NULL`
    );
    
    for (const row of rows) {
      if (row.receipt_id && !validReceiptIds.has(row.receipt_id)) {
        orphanedMetadata.push({
          id: row.id,
          originalName: row.original_name,
          storedName: row.stored_name,
          mimeType: row.mime_type,
          size: row.size,
          uploadedBy: row.uploaded_by,
          uploadedAt: row.uploaded_at,
          receiptId: row.receipt_id,
        });
      }
    }
  } catch {
    // If DB is unavailable, skip metadata detection
  }

  // Find physical files on disk with no DB metadata
  try {
    const dbFiles = new Set<string>();
    const rows = await queryMany<{ stored_name: string }>("SELECT stored_name FROM uploaded_files");
    rows.forEach((r) => dbFiles.add(r.stored_name));

    if (fs.existsSync(UPLOAD_DIR)) {
      for (const f of fs.readdirSync(UPLOAD_DIR)) {
        if (!dbFiles.has(f)) {
          orphanedFiles.push(f);
        }
      }
    }
  } catch {
    // If DB is unavailable, skip physical file detection
  }

  return { orphanedMetadata, orphanedFiles };
}

export async function cleanupOrphanUploads(): Promise<{ metadataDeleted: number; filesDeleted: number }> {
  const { orphanedMetadata, orphanedFiles } = await detectOrphanUploads();
  let metadataDeleted = 0;
  let filesDeleted = 0;

  for (const f of orphanedMetadata) {
    try {
      await query("DELETE FROM uploaded_files WHERE id = $1", [f.id]);
      try { fs.unlinkSync(filePathFor(f.storedName)); } catch { /* ignore */ }
      metadataDeleted++;
    } catch {
      // skip on error
    }
  }

  for (const f of orphanedFiles) {
    try {
      fs.unlinkSync(path.join(UPLOAD_DIR, f));
      filesDeleted++;
    } catch {
      // skip on error
    }
  }

  return { metadataDeleted, filesDeleted };
}

export async function clearAppState(): Promise<void> {
  await transaction(async (client) => {
    const clearTables = [
      "employee_transfers", "receipt_lines", "issue_lines", "return_allocs", "return_lines",
      "asset_history", "approvals", "audit", "ledger", "uploaded_files",
      "receipts", "issues", "returns", "adjustments", "damages", "assets", "employees",
      "departments", "products", "vendors", "companies", "sessions", "credentials",
      "role_permissions", "users", "counters", "setup_limits", "login_limits", "credential_flags",
      // The authorized Super Admin clear returns the system to first-run setup,
      // which still needs the SETUP_CODE from the server's .env.
      "setup_lock"
    ];
    for (const table of clearTables) {
      await client.query(`DELETE FROM ${table}`);
    }
    await client.query("DELETE FROM app_state");
    await client.query("INSERT INTO app_state (id, json, version, updated_at) VALUES (1, $1::jsonb, 1, NOW())", ['""']);
    await client.query("UPDATE settings SET approvals_receipt=false, approvals_issue=true, approvals_adjustment=true, approvals_vendor_return=true, approvals_user_deactivate=true, dead_stock_days=60, backup_reminder_days=7, last_backup_at=NULL WHERE id=1");
  });
}

/* =========================================================
   PostgreSQL Setup
   ========================================================= */

export async function runPostgresSetup(body: SetupBody | null, password: unknown, log: SetupLogger, startSessionFn: (userId: string) => Promise<void>, clientKey: string, limiter: import("./setup-limit.ts").AsyncSetupLimiter): Promise<SetupReply> {
  const reply = (data: Record<string, unknown>, status: number): SetupReply => ({ status, body: data });
  const recovery = (reason: string): SetupReply => {
    log({ level: "warn", event: "setup_recovery_required", reason, key: clientKey });
    return reply({ error: "Recovery required. Contact the operator." }, 409);
  };

  if (typeof password !== "string" || password.length < 8 || password.length > 128) {
    return reply({ error: "Password must be a string between 8 and 128 characters." }, 400);
  }

  const submitted = parseAndValidateSetupBody(body);
  const stateRow = await queryOne<{ json: unknown; version: number }>("SELECT json, version FROM app_state WHERE id = 1");

  // Persisted application users (the authoritative registry). Migration-created
  // FK-only SQL rows are NOT application users and never block first-run setup.
  let persistedUsers: unknown[] = [];
  let persistedJson = "";
  if (stateRow) {
    // node-postgres already parses JSONB into a JS value. Always re-stringify
    // it so an empty JSON string marker becomes '""', not the empty text that
    // would be skipped below.
    persistedJson = JSON.stringify(stateRow.json);
    if (persistedJson !== undefined) {
      let persisted: unknown;
      try { persisted = JSON.parse(persistedJson); } catch { return recovery("malformed_json"); }
      persistedUsers = typeof persisted === "object" && persisted !== null
        ? Array.isArray((persisted as { users?: unknown }).users)
          ? ((persisted as { users?: unknown }).users as unknown[])
          : []
        : [];
      const activeSAs = persistedUsers.filter((u): u is { id: string; role: string; active: boolean } =>
        typeof u === "object" && u !== null && (u as { id?: unknown }).id !== undefined &&
        (u as { role?: unknown }).role === "Super Admin" && (u as { active?: unknown }).active === true
      );
      if (activeSAs.length === 1) {
        const cred = await queryOne<{ password_hash: string }>("SELECT password_hash FROM credentials WHERE user_id = $1", [activeSAs[0].id]);
        if (!cred || !isCredentialFormat(cred.password_hash)) return recovery("credential");
        if (!verifyPasswordHash(password, cred.password_hash)) {
          await limiter.failure(clientKey);
          return reply({ error: "Wrong user or password." }, 401);
        }
        try {
          await startSessionFn(activeSAs[0].id);
        } catch {
          log({ level: "error", event: "setup_session_failed", adminId: activeSAs[0].id });
          return reply({ error: "Session creation failed. Retry with the same password." }, 500);
        }
        await limiter.success(clientKey);
        log({ level: "info", event: "setup_success", adminId: activeSAs[0].id, branch: "login" });
        return reply({ ok: true }, 200);
      }
      // No active SA: any active user means the application already has an
      // owner. Beyond that, first-run setup is only claimable from the
      // authoritative authorized-clear marker (`""`) or a missing row. A
      // damaged/inconsistent shape must never be silently overwritten.
      const anyActive = persistedUsers.some((u) => typeof u === "object" && u !== null && (u as { active?: unknown }).active === true);
      if (anyActive) return recovery("sa_count");
      if (persistedJson !== '""') return recovery("state_shape");
    }
  }

  // Setup closes permanently once the first administrator exists. The lock row
  // is separate from app_state, so damaged or emptied state can never reopen
  // setup. Only the Super Admin "clear all data" action removes it.
  const lockRow = await queryOne<{ id: number }>("SELECT id FROM setup_lock WHERE id = 1");
  if (lockRow) {
    log({ level: "warn", event: "setup_closed", key: clientKey });
    return reply({ error: "Setup is already complete. Sign in instead." }, 409);
  }

  // The one-time setup code from the server's .env (SETUP_CODE).
  const codeResult = checkSetupCode((body as { setupCode?: unknown } | null)?.setupCode);
  if (codeResult === "not_configured") {
    log({ level: "error", event: "setup_code_not_configured" });
    return reply({ error: "Setup is locked. The server operator must set SETUP_CODE (at least 12 characters) in the .env file and restart." }, 503);
  }
  if (codeResult === "wrong") {
    await limiter.failure(clientKey);
    log({ level: "warn", event: "setup_code_wrong", key: clientKey });
    return reply({ error: "Wrong setup code." }, 403);
  }

  if (!submitted) return reply({ error: "Invalid initial data." }, 400);

  // First-run setup is blocked by any surviving real credential, regardless of
  // whether an app_state row or an authorized-clear marker exists. Migration
  // FK-only placeholders are intentionally exempt: those users are marked in
  // users.created_by and are not entries in app_state.json.users.
  const persistedUserIds = persistedUsers.filter((u): u is { id: string } =>
    typeof u === "object" && u !== null && typeof (u as { id?: unknown }).id === "string"
  ).map((u) => u.id);
  const realCredentialCount = await queryOne<{ count: number }>(
    persistedUserIds.length
      ? `SELECT COUNT(*)::int AS count FROM credentials WHERE user_id = ANY($1::text[])`
      : `SELECT 0::int AS count`,
    persistedUserIds.length ? [persistedUserIds] : []
  );
  if ((realCredentialCount?.count ?? 0) !== 0) return recovery("credential");

  const survivingCredential = await queryOne<{ count: number }>(
    `SELECT COUNT(*)::int AS count
       FROM credentials c
       JOIN users u ON u.id = c.user_id
      WHERE LOWER(COALESCE(u.created_by, '')) <> 'migration'`,
  );
  if ((survivingCredential?.count ?? 0) !== 0) return recovery("credential");

  const hash = hashPassword(password);
  try {
    await transaction(async (client) => {
      // Serialize the entire setup decision. FOR UPDATE alone cannot lock a
      // singleton row that does not exist yet, so two first-run requests could
      // otherwise both pass the pre-transaction checks and each create an owner.
      // The transaction-scoped advisory lock is released automatically on
      // commit or rollback.
      await client.query("SELECT pg_advisory_xact_lock(1215306752, 2)");

      const current = await client.query("SELECT json, version FROM app_state WHERE id = 1 FOR UPDATE");
      // Re-check inside the locked transaction so a real credential written
      // after the initial snapshot cannot be bypassed by setup.
      const surviving = await client.query(
        `SELECT 1
           FROM credentials c
           JOIN users u ON u.id = c.user_id
          WHERE LOWER(COALESCE(u.created_by, '')) <> 'migration'
          LIMIT 1`,
      );
      if (surviving.rows.length > 0) throw new Error("SETUP_RECOVERY_CREDENTIAL");
      const locked = await client.query("SELECT 1 FROM setup_lock WHERE id = 1");
      if (locked.rows.length > 0) throw new Error("SETUP_CLOSED");

      // Never clobber a credential the operator did not create: if the target
      // administrator id already holds a credential (e.g. a migration row),
      // first-run setup must not silently replace it.
      const existingCred = await client.query("SELECT 1 FROM credentials WHERE user_id = $1 LIMIT 1", [submitted.id]);
      if (Number(existingCred.rows.length ?? 0) > 0) throw new Error("SETUP_RECOVERY_CREDENTIAL");
      const currentJson = current.rows[0]?.json;
      // node-postgres returns JSONB strings as JS strings; re-stringify so the
      // authorized-clear marker is compared as the JSON literal `""`.
      const normalized = currentJson == null ? null : JSON.stringify(currentJson);
      // TOCTOU guard: inside the lock, only the authorized-clear marker or a
      // missing row may be replaced. Parsing arbitrary no-user shapes here
      // would allow first-run setup to clobber damaged state.
      if (current.rows[0] && normalized !== '""') throw new Error("SETUP_RECOVERY_STATE");
      if (!current.rows[0]) {
        await client.query("INSERT INTO app_state (id, json, version, updated_at) VALUES (1, $1::jsonb, 1, NOW())", [submitted.str]);
      } else {
        await client.query("UPDATE app_state SET json=$1::jsonb, version=version+1, updated_at=NOW() WHERE id=1", [submitted.str]);
      }

      // Create the application users and permissions BEFORE the credential:
      // the PG schema requires credentials.user_id to reference users(id).
      const setupState = JSON.parse(submitted.str) as { users?: Array<Record<string, unknown>>; perms?: Record<string, unknown[]> };
      for (const user of setupState.users ?? []) {
        const id = String(user.id ?? "");
        if (!id) continue;
        await client.query(
          `INSERT INTO users (id, name, role, employee_id, active, backup_access, created_by, created_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
          [id, String(user.name ?? ""), String(user.role ?? "Receptionist"), user.employeeId == null ? null : String(user.employeeId), user.active !== false, user.backupAccess === true, String(user.createdBy ?? "System"), String(user.createdAt ?? new Date().toISOString())]
        );
      }
      for (const [role, permissions] of Object.entries(setupState.perms ?? {})) {
        if (!Array.isArray(permissions)) continue;
        for (const permission of permissions) {
          await client.query("INSERT INTO role_permissions (role, permission) VALUES ($1,$2) ON CONFLICT DO NOTHING", [role, String(permission)]);
        }
      }
      await client.query("INSERT INTO credentials (user_id, password_hash) VALUES ($1, $2)", [submitted.id, hash]);
      await client.query("INSERT INTO setup_lock (id, completed_at) VALUES (1, NOW())");
    });
  } catch (error) {
    // Never log a raw error message here: database errors can contain SQL text
    // and schema details. Only named internal sentinels and the error class
    // are safe to record.
    const message = error instanceof Error ? error.message : "";
    const reason = message === "SETUP_RECOVERY_CREDENTIAL"
      ? "credential"
      : message === "SETUP_RECOVERY_STATE"
        ? "invalid_state"
        : error instanceof Error ? error.name : "unknown_error";
    log({ level: "error", event: "setup_request_failed", reason });
    if (error instanceof Error && error.message === "SETUP_CLOSED") return reply({ error: "Setup is already complete. Sign in instead." }, 409);
    if (error instanceof Error && error.message === "SETUP_RECOVERY_CREDENTIAL") return recovery("credential");
    if (error instanceof Error && error.message === "SETUP_RECOVERY_STATE") return recovery("invalid_state");
    return reply({ error: "Setup failed." }, 500);
  }

  try {
    await startSessionFn(submitted.id);
  } catch {
    log({ level: "error", event: "setup_session_failed", adminId: submitted.id });
    return reply({ error: "Session creation failed. Retry with the same password." }, 500);
  }
  await limiter.success(clientKey);
  log({ level: "info", event: "setup_success", adminId: submitted.id, branch: "created" });
  return reply({ ok: true }, 200);
}

export async function makePostgresSetupLimiter(): Promise<import("./setup-limit.ts").AsyncSetupLimiter> {
  const check = async (key: string) => {
    const now = Date.now();
    const row = await queryOne<{ fails: number; locked_until: Date | null; window_start: Date | null; requests: number }>(
      "SELECT fails, locked_until, window_start, requests FROM setup_limits WHERE key=$1", [key]
    );
    if (row?.locked_until && row.locked_until.getTime() > now) return { allowed: false };
    return await transaction(async (client) => {
      const result = await client.query("SELECT fails, locked_until, window_start, requests FROM setup_limits WHERE key=$1 FOR UPDATE", [key]);
      const locked = result.rows[0] as { fails: number; locked_until: Date | null; window_start: Date | null; requests: number } | undefined;
      if (locked?.locked_until && new Date(locked.locked_until).getTime() > now) return { allowed: false };
      if (locked) {
        const windowStart = locked.window_start ? new Date(locked.window_start).getTime() : 0;
        if (locked.locked_until) await client.query("UPDATE setup_limits SET fails=0, locked_until=NULL, requests=1, window_start=NOW() WHERE key=$1", [key]);
        else if (windowStart > now - 60000 && locked.requests >= 10) return { allowed: false };
        else await client.query("UPDATE setup_limits SET requests=CASE WHEN window_start IS NOT NULL AND window_start > NOW()-INTERVAL '60 seconds' THEN requests+1 ELSE 1 END, window_start=CASE WHEN window_start IS NOT NULL AND window_start > NOW()-INTERVAL '60 seconds' THEN window_start ELSE NOW() END WHERE key=$1", [key]);
      } else {
        await client.query("INSERT INTO setup_limits (key, fails, locked_until, window_start, requests) VALUES ($1,0,NULL,NOW(),1)", [key]);
      }
      return { allowed: true };
    });
  };
  return {
    check,
    failure: async (key: string) => {
      await transaction(async (client) => {
        await client.query("INSERT INTO setup_limits (key, fails, locked_until, window_start, requests) VALUES ($1,1,NULL,NOW(),1) ON CONFLICT (key) DO UPDATE SET fails=setup_limits.fails+1, locked_until=CASE WHEN setup_limits.fails+1>=5 THEN NOW()+INTERVAL '10 minutes' ELSE setup_limits.locked_until END", [key]);
      });
    },
    success: async (key: string) => { await query("DELETE FROM setup_limits WHERE key=$1", [key]); },
  };
}

export async function restoreUploadedFileMetadata(file: {
  id: string; originalName: string; storedName: string; mimeType: string;
  size: number; uploadedBy: string; uploadedAt: string; receiptId: string | null;
}): Promise<void> {
  await query(
    `INSERT INTO uploaded_files (id, original_name, stored_name, mime_type, size, uploaded_by, uploaded_at, receipt_id, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$7)
     ON CONFLICT (id) DO UPDATE SET original_name=EXCLUDED.original_name, stored_name=EXCLUDED.stored_name,
       mime_type=EXCLUDED.mime_type, size=EXCLUDED.size, uploaded_by=EXCLUDED.uploaded_by,
       uploaded_at=EXCLUDED.uploaded_at, receipt_id=EXCLUDED.receipt_id, created_at=EXCLUDED.created_at`,
    [file.id, file.originalName, file.storedName, file.mimeType, file.size, file.uploadedBy, file.uploadedAt, file.receiptId]
  );
}