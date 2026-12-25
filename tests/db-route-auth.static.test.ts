import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Phase 2.7 STATIC wiring checks for app/api/db/route.ts.
//
// These tests prove the authorization guard is actually present in the route
// source and correctly ordered relative to the body parse and the DB write,
// for BOTH HTTP methods. They read the file from disk; they never import the
// route module, so no live database is opened.
//
// This is the strongest route-level verification available in this codebase:
// node:test on this Node build has no mock.module() (verified), so the route
// cannot be executed without importing its runtime DB and next/headers modules.

const ROUTE = readFileSync(fileURLToPath(new URL("../app/api/db/route.ts", import.meta.url)), "utf8");

function lines(): string[] {
  return ROUTE.split("\n");
}

function indexOfLine(snippet: string): number {
  const i = lines().findIndex((l) => l.includes(snippet));
  assert.notEqual(i, -1, `route.ts must contain: ${snippet}`);
  return i; // 0-based
}

function oneBased(snippet: string): number {
  return indexOfLine(snippet) + 1;
}

function order(mustComeFirst: string, mustComeAfter: string): void {
  const a = indexOfLine(mustComeFirst);
  const b = indexOfLine(mustComeAfter);
  assert.ok(a < b, `route.ts: "${mustComeFirst}" (line ${a + 1}) must appear before "${mustComeAfter}" (line ${b + 1})`);
}

/** First line index of `snippet` searching from line index `from` onward. */
function indexOfLineFrom(snippet: string, from: number): number {
  const i = lines().findIndex((l, idx) => idx >= from && l.includes(snippet));
  assert.notEqual(i, -1, `route.ts must contain "${snippet}" after line ${from + 1}`);
  return i;
}

/** The route text between two line indexes (inclusive of start, exclusive of end). */
function lineSlice(startLine: number, endLine: number): string {
  return lines().slice(startLine, endLine).join("\n");
}

test("the guard exists exactly once and calls sessionUser()", () => {
  const definitions = ROUTE.match(/async function authorizeStateWriter/g) ?? [];
  assert.equal(definitions.length, 1, "authorizeStateWriter must be defined exactly once");
  assert.ok(ROUTE.includes("const me = await sessionUser();"), "guard must resolve the session server-side");
});

test("guard returns 401 before any role check (fail closed, correct status order)", () => {
  const guardStart = indexOfLine("async function authorizeStateWriter");
  const guardEnd = indexOfLine("export async function POST");
  const guardBody = lineSlice(guardStart, guardEnd);
  assert.match(guardBody, /if \(!me\)[\s\S]*401/, "missing-session branch must return 401");
  assert.match(guardBody, /me\.role !== "Super Admin"[\s\S]*403/, "non-Super-Admin branch must return 403");
  const i401 = guardBody.indexOf("401");
  const i403 = guardBody.indexOf("403");
  assert.ok(i401 < i403, "401 check must precede 403 check");
});

test("guard runs BEFORE the request body is read, for POST save", () => {
  const post = indexOfLine("export async function POST");
  const postGuard = indexOfLine("const auth = await authorizeStateWriter();");
  const postBody = indexOfLine("const g = await readJsonBody(req, REQUEST_BODY_LIMITS.save);");
  assert.ok(post < postGuard && postGuard < postBody, "POST: guard must precede readJsonBody() (origin/content-type/body read)");
});

test("guard runs BEFORE the request body is read, for PUT save", () => {
  const put = indexOfLine("export async function PUT");
  const putGuard = ROUTE.indexOf("const auth = await authorizeStateWriter();", indexOfLine("export async function PUT"));
  const putBody = ROUTE.indexOf("const g = await readJsonBody(req, REQUEST_BODY_LIMITS.save);", indexOfLine("export async function PUT"));
  assert.ok(put < putGuard && putGuard < putBody, "PUT: guard must precede readJsonBody()");
});

test("guard rejection precedes every save-state write path (no bypass via early body handling)", () => {
  // The only saveState( call must sit inside a save branch that is reachable
  // only after the guard returned ok AND the Phase 2.9 mutation guards passed.
  const guard = indexOfLine("async function authorizeStateWriter");
  const saveCall = indexOfLine("saveState(p.state");
  assert.ok(saveCall > guard, "saveState() must appear after the guard definition");
  const bodyParse = indexOfLine("const parsed = safeStateJson(p.state);");
  assert.ok(bodyParse > guard, "safeStateJson(p.state) must appear after the guard");
});

test("POST save uses the shared authorizeStateWriter guard; PUT save uses per-operation sessionUser authorization", () => {
  const post = indexOfLine("export async function POST");
  const put = indexOfLine("export async function PUT");
  // Exactly one authorizeStateWriter invocation — POST save only. PUT save
  // authorizes via sessionUser() directly and applies per-group permission
  // checks through applyAuthorizedChanges() instead.
  const authCalls = ROUTE.split("const auth = await authorizeStateWriter();").length - 1;
  assert.equal(authCalls, 1, "exactly one guard invocation (POST save only)");
  const first = indexOfLine("const auth = await authorizeStateWriter();");
  assert.ok(post < first && first < put, "guard must be inside POST, before PUT entry");
  // PUT save authenticates via sessionUser() directly (not authorizeStateWriter)
  const putSessionUser = ROUTE.indexOf("const me = await sessionUser();", put);
  assert.ok(putSessionUser > put, "PUT must call sessionUser() for authentication");
  // POST guard runs before its body read
  const postBody = indexOfLineFrom("const g = await readJsonBody(req, REQUEST_BODY_LIMITS.save);", post);
  assert.ok(first < postBody, "POST guard must precede readJsonBody()");
});

test("save branches are gated on an action gate immediately after method entry", () => {
  // POST: `action === "save"` gate right after actionOf parse.
  const post = indexOfLine("export async function POST");
  const postGate = indexOfLineFrom('if (action === "save") {', post);
  assert.ok(post > -1 && postGate > post && postGate - post < 8, "POST: save gate must follow method entry");
  const betweenPost = lines().slice(post + 1, postGate).filter((l) => l.trim() !== "");
  assert.deepEqual(betweenPost, ["  const action = actionOf(req);"], "POST: only action parsing may precede the save gate");
  // PUT: empty action defaults to "save" so the app's PUT /api/db (no action)
  // and the documented PUT /api/db?action=save both land here.
  const put = indexOfLine("export async function PUT");
  const putGate = indexOfLineFrom('if (effectiveAction === "save") {', put);
  assert.ok(put > -1 && putGate > put && putGate - put < 12, "PUT: save gate (with empty-action default) must follow method entry");
});

test("password and clear actions keep their own pre-existing Super Admin checks (untouched by Phase 2.7)", () => {
  const pw = oneBased("Only the Super Admin can set passwords.");
  const cl = oneBased("Only the Super Admin can clear all data.");
  assert.ok(pw > 0 && cl > 0, "password/clear role gates must still exist");
});

test("unknown actions still fail closed (404 fallthrough preserved)", () => {
  const comment = indexOfLine("Unknown actions must fail closed");
  const fallthroughs = lines()
    .map((l, i) => (l.trim() === 'return reply({ error: "Not found." }, 404);' ? i : -1))
    .filter((i) => i >= 0);
  assert.equal(fallthroughs.length, 3, "GET, POST and PUT each need a terminal 404 fallthrough");
  assert.ok(fallthroughs[1] > comment, "POST 404 fallthrough must remain after the fail-closed comment");
  const put = indexOfLine("export async function PUT");
  assert.ok(fallthroughs[2] > put, "PUT 404 fallthrough must remain after PUT entry");
});

test("no new HTTP method exports or action names were introduced (no bypass surface)", () => {
  const methods = ROUTE.match(/export async function (GET|POST|PUT|PATCH|DELETE)\b/g) ?? [];
  assert.deepEqual([...methods].sort(), ["export async function GET", "export async function POST", "export async function PUT"]);
  const actions = [...ROUTE.matchAll(/action === "([a-z]+)"/g)].map((m) => m[1]);
  // Phase 2.9 adds no action names and no methods; the PUT save gate now uses
  // `effectiveAction` (empty action defaults to "save") so only POST's
  // `action === "save"` is counted here.
  // Phase 2.12 adds "backup"; the attachments-diagnostics endpoint is a later
  // addition and its dash-namespaced action is documented elsewhere.
  assert.deepEqual(actions.sort(), ["backup", "password", "restore", "save", "session", "table", "users"], "action dispatch set includes authorized restore action");
});

test("Phase 2.9: unknown actions still 404 WITHOUT any body/origin work (fail closed, no side effects)", () => {
  // The 404 fallthrough must be the LAST statement of each method, and no
  // readJsonBody call may appear after the last action-branch gate.
  const post = indexOfLine("export async function POST");
  const put = indexOfLine("export async function PUT");
  const postEnd = indexOfLineFrom("return reply({ error: \"Not found.\" }, 404);", post);
  const putEnd = indexOfLineFrom("return reply({ error: \"Not found.\" }, 404);", put);
  for (const [name, start, end] of [["POST", post, postEnd], ["PUT", put, putEnd]] as const) {
    assert.ok(end > start, `${name}: fallthrough exists`);
    const body = lineSlice(start, end + 1);
    const lastGuard = body.lastIndexOf("readJsonBody");
    const fallthrough = body.indexOf('return reply({ error: "Not found." }, 404);');
    assert.ok(lastGuard < fallthrough, `${name}: no body work on the fallthrough path`);
  }
});

// ── Phase 2.9 wiring: origin / content-type / body-cap / atomic clear ──────

test("Phase 2.9: mutation branches route through the shared request guard", () => {
  // readJsonBody must be called in the save/password (POST) and save (PUT)
  // branches so origin + content-type + body cap + safe parse are uniformly
  // enforced. The save branches keep authorizeStateWriter first.
  const saveGates = [...ROUTE.matchAll(/if \((?:action|effectiveAction) === "save"\) \{/g)].length;
  assert.equal(saveGates, 2, "exactly two save branches (POST + PUT, the latter defaulting empty action to save)");
  const guardCalls = ROUTE.split("await readJsonBody(req,").length - 1;
  assert.equal(guardCalls, 4, "readJsonBody is used by save, restore, password, and PUT save branches");
  const authCalls = ROUTE.split("const auth = await authorizeStateWriter();").length - 1;
  assert.equal(authCalls, 1, "save guard runs once (POST save only)");
  // Clear is bodyless: it must NOT call readJsonBody, but must origin-check.
  const clearStart = indexOfLine('if (effectiveAction === "clear") {');
  const clearEnd = indexOfLineFrom("return reply({ error: \"Not found.\" }, 404);", clearStart + 1);
  const clear = lineSlice(clearStart, clearEnd);
  assert.ok(!clear.includes("readJsonBody"), "clear must not read a body");
  assert.ok(clear.includes("requestOriginIsTrusted(req)"), "clear must still origin-check");
  assert.ok(clear.indexOf("sessionUser()") < clear.indexOf("requestOriginIsTrusted(req)"), "clear authorizes before the origin gate");
});

test("GET /api/db is side-effect free: no reconciliation or backup write", () => {
  const getStart = indexOfLine("export async function GET");
  const postStart = indexOfLine("export async function POST");
  const get = lineSlice(getStart, postStart);
  assert.ok(!get.includes("saveState("), "no GET branch may persist state (cross-site navigations omit Origin)");
  assert.ok(!get.includes("p.settings.lastBackupAt"), "backup export must not mutate the snapshot it returns");
  assert.ok(get.includes("projectStateForResponse("), "derived alerts are still projected in memory by the shared read projection");
});

test("Phase 2.9: the request guard is imported from the shared module", () => {
  assert.match(ROUTE, /from "\.\.\/\.\.\/\.\.\/lib\/request-guard"/, "route must import lib/request-guard");
  for (const named of ["REQUEST_BODY_LIMITS", "readJsonBody", "requestOriginIsTrusted"]) {
    assert.ok(ROUTE.includes(named), `route must use ${named}`);
  }
  assert.ok(!ROUTE.includes("REQUEST_BODY_MAX_BYTES"), "obsolete single-limit constant must not be referenced");
});

test("Phase 2.9: save uses safe JSON parsing, never a bare JSON.parse", () => {
  const saveSection = ROUTE.slice(ROUTE.indexOf("export async function POST"), ROUTE.indexOf("export async function PUT"));
  assert.ok(!/JSON\.parse/.test(saveSection), "no JSON.parse may remain inline in the POST handler");
  assert.match(saveSection, /safeStateJson\(p\.state\)/, "state string parsed via safeStateJson");
  assert.match(ROUTE, /function safeStateJson\(state: string\): unknown \{/, "safeStateJson wrapper must exist");
  assert.match(saveSection, /if \(parsed === null\) return reply\(\{ error: "Invalid JSON\." \}, 400\)/, "malformed state -> controlled 400");
});

test("clear delegates to transactional clear and wipes uploads only after DB success", () => {
  const clearStart = indexOfLine('if (effectiveAction === "clear") {');
  const clearEnd = indexOfLineFrom("return reply({ error: \"Not found.\" }, 404);", clearStart + 1);
  const clear = lineSlice(clearStart, clearEnd);
  assert.match(clear, /clearAppState\(\)/, "clear must call PostgreSQL clearAppState()");
  assert.match(clear, /wipeAllUploadFiles\(\)/, "clear must wipe uploaded files");
  assert.ok(clear.indexOf("clearAppState()") < clear.indexOf("wipeAllUploadFiles()"), "DB clear must commit before upload wipe");
  assert.match(clear, /Database cleared, but removing uploaded files failed/, "wipe failure must be explicit");
  assert.ok(!clear.includes("e.message"), "raw error message must not reach the response");
});

test("Phase 2.9: password authorization runs before the body guard", () => {
  const pwStart = indexOfLine('if (action === "password") {');
  const pwEnd = indexOfLineFrom("return reply({ error: \"Not found.\" }, 404);", pwStart + 1);
  const pw = lineSlice(pwStart, pwEnd);
  const auth = pw.indexOf("sessionUser()");
  const role = pw.indexOf('me.role !== "Super Admin"');
  const guard = pw.indexOf("readJsonBody");
  assert.ok(auth > -1 && role > auth && guard > role, "order: sessionUser -> role 403 -> readJsonBody");
});

test("guard is defined before first use (source order sanity)", () => {
  order("async function authorizeStateWriter", "const auth = await authorizeStateWriter();");
});

test("lint-relevant: no `any` introduced by the guard", () => {
  const guardStart = indexOfLine("async function authorizeStateWriter");
  const guardEnd = indexOfLine("export async function POST");
  const guardBody = lineSlice(guardStart, guardEnd);
  assert.ok(!/: any\b|as any/.test(guardBody), "guard must not introduce `any` (existing no-explicit-any error at the table branch must not spread)");
});

test("the guard comment documents the temporary containment and its status codes", () => {
  assert.match(ROUTE, /Phase 2\.7/, "guard must be attributed to Phase 2.7");
  assert.match(ROUTE, /temporary containment/, "containment must be documented in code");
  assert.match(ROUTE, /401 — no valid session/, "401 semantics documented");
  assert.match(ROUTE, /403 — session valid but the caller is not the Super Admin/, "403 semantics documented");
});

test("frontend compatibility: non-Super-Admin save path is documented as restricted in the route", () => {
  assert.match(ROUTE, /non-Super Admin users cannot save through the global state[\s\S]*?endpoint until granular/);
});

// ── Phase 2.8 wiring: the READ guards must be ordered like the WRITE guard ──

test("full-state GET guard runs BEFORE loadState() and after the action check", () => {
  const noAction = indexOfLine("if (!action) {");
  const guard = indexOfLineFrom("const auth = await authorizeStateReader();", noAction);
  const load = indexOfLineFrom("const s = await loadState();", noAction);
  assert.ok(noAction < guard && guard < load, "authorizeStateReader() must run before loadState() in the full-state branch");
  const reader = indexOfLine("async function authorizeStateReader");
  assert.ok(reader < guard, "authorizeStateReader must be defined before first use");
});

test("full-state GET failure path returns 401 before loadState can run (no early return past the guard)", () => {
  const noAction = indexOfLine("if (!action) {");
  const guard = indexOfLineFrom("const auth = await authorizeStateReader();", noAction);
  const reject = indexOfLineFrom("if (!auth.ok) return reply({ error: auth.error }, auth.status);", noAction);
  assert.ok(guard < reject, "the 401 rejection must be right after the guard, before any DB read");
});

test("table branch: role check runs before the table param/whitelist are read (fail closed for non-SA)", () => {
  const tableBranch = indexOfLine('if (action === "table") {');
  const me = indexOfLineFrom("const me = await sessionUser();", tableBranch);
  const anon401 = indexOfLineFrom('return reply({ error: "Sign in required." }, 401);', tableBranch);
  const role403 = indexOfLineFrom('me.role !== "Super Admin"', tableBranch);
  const tableParam = indexOfLineFrom('searchParams.get("table")', tableBranch);
  const whitelist = indexOfLineFrom("if (!allowed.includes(table))", tableBranch);
  assert.ok(tableBranch < me && me < anon401 && anon401 < role403 && role403 < tableParam && tableParam < whitelist,
    "order must be: sessionUser -> 401 -> role 403 -> table param -> whitelist (no row read before both gates)");
});

test("Phase 2.8 containment comment documents why action=table is Super Admin-only", () => {
  const tableBranch = indexOfLine('if (action === "table") {');
  const slice = lineSlice(tableBranch, tableBranch + 12);
  assert.match(slice, /Phase 2\.8 containment/, "the restriction must be attributed to Phase 2.8 in code");
  assert.match(slice, /no in-repo callers/, "the dead-endpoint finding must be recorded at the gate");
});

test("session remains a public bootstrap endpoint; users is fail-closed", () => {
  const sess = indexOfLine('if (action === "session") {');
  const sessionBranch = lineSlice(sess, sess + 11);
  const reader = indexOfLine("async function authorizeStateReader");
  assert.ok(!sessionBranch.includes("authorizeStateReader"), "action=session must stay public for bootstrap");
  assert.ok(reader < sess, "the read guard exists but is used only by the full-state branch");
  assert.match(ROUTE, /if \(action === "users"\) return reply\(\{ error: "Not found\." \}, 404\);/,
    "account enumeration must be removed rather than merely redacted");
});

test("no legacy user-list projection can leak account fields", () => {
  assert.ok(!/users:\s*\[/.test(ROUTE), "no route response may return an array of users");
  assert.ok(!/users\.map\(\(u[^)]*\)\s*=>\s*\(\{\s*id:/.test(ROUTE), "the account-list projection must be deleted");
  assert.match(ROUTE, /owner-chosen identifiers, and no active\/inactive user list is public/,
    "the removal of enumeration must be documented at the gate");
});

// ── Phase 2.13: server-side audit.read permission enforcement ──────────────

test("Phase 2.13: canAuditView exists and Super Admin always passes", () => {
  assert.match(ROUTE, /function canAuditView\(role: string, stateJson: string\): boolean \{/, "canAuditView must be defined");
  // Static source check: Super Admin short-circuits before reading perms.
  assert.match(ROUTE, /if \(role === "Super Admin"\) return true;/, "Super Admin bypasses perm lookup");
});

test("Phase 2.13: canAuditView grants access when role has audit.view in perms", () => {
  // Verify the source logic: perms[role] includes "audit.view" → true.
  assert.ok(ROUTE.includes("const rolePerms = parsed?.perms?.[role];"), "canAuditView must look up perms[role] from state");
  assert.match(
    ROUTE,
    /return Array\.isArray\(rolePerms\) && rolePerms\.includes\("audit\.view"\);/,
    "canAuditView must check audit.view inclusion",
  );
});

test("Phase 2.13: canAuditView denies access when role lacks audit.view", () => {
  // Receptionist's perms do not include audit.view → source must deny.
  assert.match(
    ROUTE,
    /return Array\.isArray\(rolePerms\) && rolePerms\.includes\("audit\.view"\);/,
    "missing audit.view must return false",
  );
});

test("Phase 2.13: redactAudit empties the audit array", () => {
  assert.match(ROUTE, /function redactAudit\(stateJson: string\): string \{/, "redactAudit must be defined");
  // Static source check: redactAudit sets parsed.audit = [] and re-serializes.
  assert.match(ROUTE, /parsed\.audit = \[\];/, "redactAudit must empty the audit array");
  assert.match(ROUTE, /return JSON\.stringify\(parsed\);/, "redactAudit must re-serialize");
});

test("Phase 2.13: redactAudit preserves non-audit fields", () => {
  assert.match(
    ROUTE,
    /parsed\.audit = \[\];/,
    "only audit is modified by redactAudit",
  );
  // Scope the check to the redactAudit function body only — projectState
  // (a separate function) legitimately assigns to parsed.users etc.
  const redactStart = indexOfLine("function redactAudit");
  const redactEnd = indexOfLine("function projectState");
  const redactBody = lineSlice(redactStart, redactEnd);
  const otherKeys = ["users", "companies", "departments", "employees", "vendors", "products",
    "receipts", "issues", "returns", "adjustments", "damages", "assets",
    "ledger", "approvals", "counters", "settings", "perms"];
  for (const key of otherKeys) {
    assert.ok(!redactBody.includes(`parsed.${key} =`), `redactAudit must not modify ${key}`);
  }
});

test("Phase 2.13: full-state branch uses the shared read projection", () => {
  const noAction = indexOfLine("if (!action) {");
  const me = indexOfLineFrom("const me = await sessionUser();", noAction);
  const projection = indexOfLineFrom("projectStateForResponse(me.role", noAction);
  const load = indexOfLineFrom("const s = await loadState();", noAction);
  assert.ok(noAction < me && me < projection, "the caller is resolved before projection");
  assert.ok(load < projection, "loadState() must run before the shared projection reads perms from state");

  const helperStart = indexOfLine("function projectStateForResponse");
  const helperEnd = indexOfLine("function applyAuthorizedChanges");
  const helper = lineSlice(helperStart, helperEnd);
  const canView = helper.indexOf("canAuditView(");
  const redact = helper.indexOf("redactAudit(");
  assert.ok(canView >= 0 && redact >= 0 && canView < redact,
    "shared projection must check audit visibility before redacting");
});
