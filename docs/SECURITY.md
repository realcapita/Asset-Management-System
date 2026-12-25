# Security Requirements

## Authentication

- Passwords hashed with scrypt: `salt:hash` = 32 hex + 128 hex (161 chars).
- `verifyPassword` gates on the strict format regex BEFORE derivation.
  (Historical defect: malformed stored hashes verified TRUE — fixed.)
- Sessions: 32-byte random token, httpOnly, SameSite=Lax, Secure in production,
  7-day expiry, stored server-side in `sessions`.

## Authorization

- Super Admin only: password resets, clear-all, restore, and raw table reads (`GET /api/db?action=table`, temporary containment).
- Full-state reads (`GET /api/db`) require a valid active session; anonymous callers receive 401 before state is loaded.
- Login/setup bootstrap endpoints (`action=session`, `action=users`) remain public by design and expose only minimal identity fields needed for bootstrap.
- Server-side permission checks are authoritative for protected API operations. Client UI gating improves UX but must not be treated as a security boundary.

## Secrets and logging

- No secrets in source. `.env*` files are gitignored; `.env.example` contains names only.
- Do not log passwords, password hashes, session tokens, CSRF tokens, raw credentials, or sensitive database connection strings.

## Database and storage safety

- PostgreSQL is the only supported runtime. `PIDS_TEST_DB` is rejected as unsupported legacy SQLite isolation; tests must use explicitly allowlisted disposable PostgreSQL databases.
- Tests/scripts that touch PostgreSQL must use explicitly allowlisted disposable scratch databases and refuse protected/unknown targets.
- Migration/schema initialization is code-managed: `lib/migrations.ts` records schema versions in `schema_migrations`. Legacy SQLite import tooling has been retired; no migration utility may import or merge legacy SQLite data into a PostgreSQL target.
- Uploads are stored on disk (`data/uploads` default or `IMS_UPLOAD_DIR`). Upload storage must be persistent and backed up with the database in production/shared deployments.

## Input and request hardening

- Request bodies are parsed safely; malformed/empty JSON bodies return controlled 400 responses.
- Mutating endpoints enforce same-origin/CSRF protections. A missing Origin may be allowed for non-browser/server flows where implemented, but a present Origin must match the request origin exactly; `Origin: null` and mismatches are rejected. `X-Forwarded-*` headers are not trusted as origin authority.
- JSON mutation endpoints require strict `application/json` content type handling; upload endpoints enforce multipart form-data constraints.
- Body size is enforced while streaming. `REQUEST_BODY_LIMITS` currently caps auth-small bodies at 8 KB, setup at 64 KB, save at 12 MB, restore at 64 MB, and uploads at 6 MB + 64 KB multipart overhead.
- State payloads are validated server-side (`lib/validate-state.ts`) before persistence/restore. Saves also run `validateOrgChanges()` (`lib/org-rules.ts`) for office codes, designations and asset codes.
- Excel exports neutralize text that starts with `=`, `+`, `-`, `@`, TAB or CR, so a cell can never run as a formula.
- Clear-all is bodyless: Super Admin authorization, Origin gate, atomic transaction (`lib/clear-state.ts`), and generic errors on failure.

## APIs

- `POST /api/auth/setup`: needs the one-time `SETUP_CODE` from `.env`
  (compared in constant time; wrong code counts as a failed attempt; in
  production setup is locked until a code of 12+ characters is configured).
  Closed for good after the first administrator (`setup_lock` table).
- Origin gate behind a reverse proxy: Next.js resolves `req.url` from its
  bind address, so the public address is configured server-side in
  `APP_ORIGIN`. `X-Forwarded-Host` is never trusted.
- Private system: `X-Robots-Tag: noindex, nofollow, noarchive, nosnippet` on
  every response, robots meta tag, and `robots.txt` with `Disallow: /`.
  `npm run check:private -- URL` verifies that no page, API or upload shows
  company data without a session.
- `POST /api/auth/setup`: rate limited (5 fails → 10 min lock; 10 req/min),
  persistent in PostgreSQL `setup_limits`; storage failure → 503 fail closed.
- Client identity: NO trusted proxy configured → one shared bucket
  (documented DoS trade-off; see `lib/setup-route.ts`).
- `X-Forwarded-For` / `X-Real-IP` are never trusted.

## Fail-closed recovery

- Case D (damaged state, SA mismatch, bad credential) → 409 operator recovery.
  No promotion, no credential iteration, no client-supplied identity.

## Rate limiting notes

- Login lockout is persistent in PostgreSQL `login_limits`, per account: 5 failures lock the account for 10 minutes.
- Setup limiter is persistent and shared across restarts.
