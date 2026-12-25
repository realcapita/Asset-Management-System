# Architecture

## Stack

| Area | Current implementation | Notes |
|---|---|---|
| Web framework | Next.js 16.4.6 (App Router, Route Handlers) | `package.json`; App Router route handlers |
| UI | React 19.3.0, Tailwind CSS 4.3.3, lucide-react | App Router client/server components; Tailwind v4 via PostCSS |
| Language | TypeScript 5, `strict` | Lockfile resolves TypeScript 5.9.3 |
| Database runtime | PostgreSQL via `pg` 8.23.1 | Sole runtime backend; fail-fast on missing/misconfigured PostgreSQL |
| Testing | Node `node:test` + Playwright 1.65.1 | `npm test` runs `scripts/test-all.mjs`; disposable PG scratch DBs only |

## Runtime database mode

The runtime is **PostgreSQL-only** behind `lib/db-runtime.ts`.

| Mode | Selection | Intended use | Notes |
|---|---|---|---|
| PostgreSQL | Required (`DATABASE_URL` or `PGHOST`/`PGPORT`/`PGDATABASE`/`PGUSER`/`PGPASSWORD`) | All runtime environments | Fails fast with actionable error when PostgreSQL is missing/misconfigured. No SQLite runtime/fallback/auto-switch. |

Key implementation files:

- `lib/db-mode.ts` - PostgreSQL-only runtime guard; rejects unsupported `PIDS_TEST_DB`/SQLite mode.
- `lib/db-runtime.ts` - runtime dispatch for `pingDatabase`, `loadState`, `saveState`, `readUsers`, `initializeAppState`.
- `lib/db-pg.ts` - PostgreSQL runtime engine, schema init, advisory-lock serialization, `app_state` CAS, auth/session/setup/upload helpers.
- `lib/migrations.ts` - PostgreSQL schema migration ledger (`schema_migrations`, baseline v1).
- `lib/db.ts` / `lib/db-schema.ts` - legacy SQLite fail-fast guards/stubs, not runtime engines.

## Data and storage model

- **Authoritative runtime state:** `app_state` stores the application JSON state and version. Reads/writes use optimistic concurrency (CAS/version checks) to prevent silent lost updates.
- **Schema ledger:** `schema_migrations` records applied schema versions. Startup/schema initialization is forward-only; there are no automatic down migrations.
- **PostgreSQL state:** authoritative runtime state is `app_state` in PostgreSQL, plus relational/auth/file tables. Schema initialization is code-managed and recorded in `schema_migrations`.
- **Uploads:** physical files are stored on disk in `data/uploads` by default or `IMS_UPLOAD_DIR` when configured. Upload metadata is stored in PostgreSQL. Backups/restores must treat DB state and upload storage as related operational data.
- **No SQLite:** the old `data/pids.sqlite` files were removed from the project. They are not runtime, build or test dependencies, and the guards still refuse that path as a write target.

## Structure

```text
app/
  api/auth/[action]/route.ts      Auth/setup/session/password/account endpoints
  api/db/route.ts                 State read/save/backup/restore/clear/table routes
  api/health/route.ts             Unauthenticated DB liveness/readiness probe
  api/uploads/route.ts            Upload list/create/delete/orphan cleanup
  api/uploads/[fileId]/route.ts   Attachment read/head/delete by file id
  components/                     AuthGate, InventoryManagement, CompanyManagement, ImageUpload,
                                  ExportMenu (Excel/PDF), AssetCodeBoxes
  layout.tsx, page.tsx, globals.css

lib/
  auth.ts, password.ts            Sessions, CSRF, password hashing/policy, login throttling
  db-mode.ts, db-runtime.ts       DB mode selection and runtime dispatch
  db.ts                           Legacy fail-fast stub; not runtime (no SQLite support)
  db-pg.ts                        PostgreSQL runtime, schema init, transactions, CAS
  migrations.ts                   Versioned schema migration ledger
  file-storage.ts                 Upload storage, validation, metadata, orphan/recovery helpers
  request-guard.ts                Origin/content-type/body-size/multipart guards
  setup*.ts, clear-state.ts       Setup flow, rate limiting, atomic clear
  org-rules.ts                    Group companies, office types, designations, asset-code rules
  export-table.ts                 Excel cells (formula-safe) and print-to-PDF page

scripts/
  test-all.mjs                    Full test orchestrator; creates disposable PG scratch DBs
  run-browser-e2e.mjs             Browser E2E orchestrator
  ...                           Guarded setup/migration/restore/verification helpers

tests/                            Node test suites (PG integration, route, business rules, safety guards)
docs/                             Project documentation
```

## Request flow (setup)

```text
POST /api/auth/setup
  -> app/api/auth/[action]/route.ts  (thin adapter)
  -> lib/setup-route.ts
       1. limiter check before body read
       2. strict JSON/content-type/origin/body guards
       3. parse + shape validation
       4. runSetup(...)
  -> lib/setup.ts
       - password policy
       - setup closed if the setup_lock row exists (409)
       - one-time SETUP_CODE check (lib/setup-code.ts; 403 wrong, 503 not configured in production)
       - TOCTOU-guarded setup transaction/decision; writes the setup_lock row
       - Cases A/B/C/D handled in one service
       - session created after commit
  -> 200/400/401/409/413/429/503/500
```

## Architecture rules

- Setup decisions live only in `lib/setup.ts`; routes do not duplicate setup cases.
- First-run setup needs `SETUP_CODE` from the server's `.env` (required when `NODE_ENV=production`) and closes for good once the first administrator exists (`setup_lock` table, separate from `app_state`). Only the Super Admin "clear all data" action removes the lock.
- Mutating endpoints must enforce origin/content-type/body-size guards and fail closed on guard/storage errors.
- Runtime must not open or depend on SQLite; PostgreSQL config/connectivity failures must fail fast with actionable errors.
- Tests and scripts that touch PostgreSQL must use explicitly allowlisted disposable scratch databases and refuse protected/unknown targets.
- Protected DBs (`real_capital_ims_owner`, `real_capital_ims_handover`, `real_capital_ims_dev`) and the old `data/pids.sqlite` path must never be used for destructive tests.

## Organization, employee and asset rules

- First setup creates the Super Admin and the 9 group companies (`GROUP_COMPANIES` in `lib/org-rules.ts`), each with its office type and designation list. Nothing else.
- An office record carries `designations`; offices with the same company name share one list.
- Employees have a company (`companyId`) and a designation from that company's list. The employee form no longer sets a department (old values are kept).
- Every asset has a unique asset code (stored in the `serial` field). The internal asset ID (`RC-FA-0001`) is still generated.
- `validateOrgChanges()` runs on every state save (`PUT` and `POST /api/db?action=save`). It checks only new or changed records, so old data keeps loading: unique office codes, valid designations, and required asset codes.
- Exports: every list offers Excel (`write-excel-file`) and PDF (browser print → Save as PDF, so Bangla text is shaped by the browser).

## Whole-state save authorization (Phase 2.7)

`POST /api/db?action=save` and `PUT /api/db?action=save` replace the ENTIRE
application state (users, roles, permission matrix, audit history) in one
write, so they are the highest-privilege operation in the app. Both methods
call `authorizeStateWriter()` BEFORE reading the request body:

- 401 "Sign in required." — no valid session (`sessionUser()` is null).
- 403 "Only the Super Admin can replace the application state." — session
  valid but `role !== "Super Admin"`.

This is deliberate TEMPORARY CONTAINMENT, not the final authorization
architecture: non-Super Admin users cannot save through the global state
endpoint until granular, domain-specific write APIs with server-side
permission checks exist. Frontend `can()` checks remain
cosmetic for this endpoint and must not be relied on.

Other `/api/db` branches are unchanged by Phase 2.7 (out of that phase's
scope): `action=session`, `action=users`, `action=table`,
`action=password` (SA-only, pre-existing),
PUT `action=clear` (SA-only, pre-existing; made atomic by Phase 2.9 — see
the final section). The full-state GET branch was then locked down by
Phase 2.8 (next section).

## Sensitive-data read authorization (Phase 2.8)

`GET /api/db` returns the ENTIRE state blob: employee names/phones/emails,
vendor contacts, unit costs, the ledger, approvals, and the full audit
history. `authorizeStateReader()` now runs BEFORE `loadState()`:

- 401 "Sign in required." — no valid active session (`sessionUser()` is null).
- Any authenticated active session (all roles) may read — the Phase 2.6
  finding was the ANONYMOUS read, not role-scoped reads; role-scoped read
  restrictions belong to the granular-API phase.

`action=session` and `action=users` deliberately stay PUBLIC: they are the
login/setup bootstrap (AuthGate reads them before any session exists) and
already return only `{id,name,role}` / `{user,setupNeeded}`. The frontend
callers were traced: `components/AuthGate.tsx:51` (full-state GET only after
`/api/auth/session` reports a user) and `components/InventoryManagement.tsx:2156`
(the 8 s poll, inside the authenticated app) — both are authenticated flows,
so the gate changes no legitimate behavior.

`GET /api/db?action=table` now requires the Super Admin role (403 otherwise,
after the 401 session check). No server-side per-table permission model
exists and the endpoint has NO in-repo callers (dead code per the Phase 2.6
audit), so the temporary containment is Super Admin-only reads. The existing
18-table whitelist is unchanged and remains the only SQL-table selection
mechanism; auth tables (`credentials`, `sessions`, `setup_limits`) stay
outside it, so the whitelist still fails closed.

## Request hardening & atomic clear

`lib/request-guard.ts` is the shared guard module for mutating requests:

1. **Same-origin/CSRF gate** - missing Origin may be allowed for non-browser/curl flows, but a present Origin must match the request origin exactly; `Origin: null` is rejected. Forwarded headers are not trusted as origin authority.
2. **Strict content type** - JSON mutation endpoints require `application/json` (with safe parameter parsing); upload endpoints enforce multipart form-data constraints.
3. **Streamed body caps** - body size is enforced while reading, not from `Content-Length`. `REQUEST_BODY_LIMITS` includes `authSmall` (8 KB), `setup` (64 KB), `save` (12 MB), `restore` (64 MB), and `upload` (6 MB + 64 KB multipart overhead).
4. **Safe parse/validation** - malformed bodies return controlled 4xx responses; state payloads are structurally validated before persistence.

Ordering invariant: authorization (session/role) runs before body processing on protected branches where applicable. `PUT /api/db?action=clear` is bodyless: Super Admin authorization, Origin gate, then atomic clear. `lib/clear-state.ts` performs clear operations in a transaction; failures roll back and routes return generic errors without leaking internal DB details.

## Testing architecture

- `npm test` runs `scripts/test-all.mjs`.
- The test orchestrator recreates only explicitly allowlisted disposable PostgreSQL scratch databases, runs Node tests serially, and sets integration guard env vars for PG-backed suites.
- PostgreSQL integration/runtime tests must use allowlisted disposable scratch databases (`PG_INTEGRATION_*` guards, `lib/pg-env.ts`, `tests/pg-test-target.ts`, suite guards). Legacy SQLite artifact paths are protected from destructive writes.
- Route tests include pure-logic, static/source-order, and runtime harness coverage. Tests must not target protected company/dev databases or real upload/backup data.
