# Real Capita IMS

Inventory, distribution and asset management for Real Capita Group: offices
of the 9 group companies, employees, products, receiving, distribution,
returns, stock adjustments, assets with asset codes, approvals, audit log,
Excel/PDF export, backups and user roles.

Built with Next.js 16, React 19, TypeScript and PostgreSQL.

| Document | For whom |
|---|---|
| [README.md](README.md) (this file) | Install and run the project |
| [DEPLOYMENT.md](DEPLOYMENT.md) | Put it on an Ubuntu VPS with HTTPS, backups, updates, rollback |
| [USER_MANUAL.md](USER_MANUAL.md) | Daily use of the system, for the owner and staff |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | How the code is organised (developers) |
| [docs/SECURITY.md](docs/SECURITY.md) | Security controls (developers) |

## What you need

- **Node.js 22.12 or newer** (tested on Node 22 in CI and Node 26 locally).
- **PostgreSQL 16 or newer** (tested on 16 in CI and 19 locally), with its
  client tools (`pg_dump`, `pg_restore`) for backups.
- About 2 GB of free memory while building.

## Fresh install (step by step)

Run every command inside the project folder.

1. **Install the packages**

   ```bash
   npm ci
   ```

2. **Create the settings file**: copy `.env.example` to `.env` and fill in:

   ```ini
   DATABASE_URL=postgresql://USER:PASSWORD@localhost:5432/real_capital_ims
   SETUP_CODE=a-long-random-code-you-choose
   IMS_UPLOAD_DIR=/path/to/a/folder/for/uploads
   ```

   - `DATABASE_URL`: your PostgreSQL user, password and a new database name.
   - `SETUP_CODE`: at least 12 characters. You type it once on the setup
     screen. Make one with `openssl rand -base64 18`.
   - `IMS_UPLOAD_DIR`: optional; default is `data/uploads` in the project.

3. **Create the empty database**

   ```bash
   npm run db:create
   ```

4. **Build and start**

   ```bash
   npm run build
   npm run start
   ```

   Open http://localhost:3000. (Use `npm run start -- -p 8080` for another port.)

5. **First-time setup**: the setup screen opens. Enter the administrator's
   name, username, email, a password, and the `SETUP_CODE` from `.env`.
   The 9 group companies with their office types and designations are created
   automatically. Nothing else is added. After this, setup is closed for good:
   only sign-in is possible.

The tables are created by the app on first start. Sign-in cookies are marked
secure in production, so on a server use HTTPS and set `APP_ORIGIN` to the
public address (see [DEPLOYMENT.md](DEPLOYMENT.md)); `http://localhost` works
for local testing without it.

## Everyday commands

| Command | What it does |
|---|---|
| `npm run start` | Start the built app (port 3000) |
| `npm run backup` | Back up the database and uploaded files to `backups/` |
| `npm run restore -- FOLDER --db NAME --yes` | Restore a backup into a new database (see DEPLOYMENT.md) |
| `npm run check:private -- URL` | Check that nothing is visible without signing in |
| `npm run demo` | Run a separate demo copy for trying things out (below) |
| `npm run handover-zip` | Make a clean zip of the project (no secrets, no data) |

## Demo database for trying things out

```bash
npm run demo
```

- Uses its own database `real_capital_ims_demo` and its own uploads folder
  `data/uploads-demo-db`. Your real database is never touched.
- Opens at http://localhost:3200. The first time, the setup code is in the
  file `data/demo-setup-code.txt`.
- `npm run demo:reset` empties the demo database to start again (old demo
  uploads are kept in a renamed folder).
- Press Ctrl+C to stop.

## For developers

```bash
npm run dev          # development server (setup code optional unless SETUP_CODE is set)
npm run typecheck
npm run lint
npm test             # unit + PostgreSQL tests on disposable scratch databases
```

Browser end-to-end tests (Playwright, disposable database `rcims_ho_e2e_scratch`,
temporary uploads folder):

```bash
npm run build
E2E_SCRIPT_APPROVED=1 E2E_SUPER_ADMIN_PASSWORD=<random> node --experimental-strip-types scripts/run-browser-e2e.mjs
```

Safety rules for tests:

- Tests only use the allow-listed scratch databases (`rcims_ho_*`). The
  company databases (`real_capital_ims_owner`, `real_capital_ims_handover`,
  `real_capital_ims_demo` and others in `lib/pg-env.ts`) are refused.
- Never enable test switches in production: `E2E_*`, `PG_INTEGRATION_*`,
  `PG_READONLY_SCRIPT_APPROVED`, `RESTORE_TO_SCRATCH_APPROVED`, `IMS_MANUAL_TEST_DB`.
- Passwords, hashes and session tokens are never printed.

Data model in short: all business data is one JSON document in the
`app_state` table, saved with a version number so two people cannot overwrite
each other (the second one is told to repeat the action). Sign-in data,
sessions and limits are in their own tables. Uploaded files are on disk in
`IMS_UPLOAD_DIR`; back them up together with the database.
