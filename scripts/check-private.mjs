/**
 * Checks that the system shows NO company data without signing in.
 *
 *   npm run check:private -- https://ims.your-company.com
 *   npm run check:private -- http://localhost:3000
 *
 * Optional: --company "RC Holdings Limited" (a name that must not appear
 * anywhere without login; default: the 9 group company names).
 * Exit code 0 = all checks passed.
 */
import { GROUP_COMPANIES } from "../lib/org-rules.ts";

// URL from the command line, or E2E_BASE_URL when run by the browser test suite.
const base = (process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : process.env.E2E_BASE_URL || "").replace(/\/$/, "");
if (!/^https?:\/\//.test(base)) {
  console.error("Usage: npm run check:private -- https://your-address");
  process.exit(2);
}
const i = process.argv.indexOf("--company");
const names = i > 0 ? [process.argv[i + 1]] : GROUP_COMPANIES.map((c) => c.name);

let failed = 0;
function check(label, ok, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
}
async function get(path, init = {}) {
  const res = await fetch(base + path, { redirect: "manual", ...init });
  const text = await res.text();
  return { status: res.status, text, headers: res.headers };
}
const leaks = (text) => names.filter((n) => text.includes(n));

const home = await get("/");
check("home page loads (sign-in screen)", home.status === 200, `status=${home.status}`);
check("home page has no company data", leaks(home.text).length === 0, leaks(home.text).join(", "));
check("noindex header is sent", /noindex/i.test(home.headers.get("x-robots-tag") || ""));
check("noindex meta tag is present", /<meta[^>]+name="robots"[^>]+noindex/i.test(home.text));

const robots = await get("/robots.txt");
check("robots.txt blocks everything", robots.status === 200 && /Disallow:\s*\/\s*$/m.test(robots.text));

for (const path of ["/api/db", "/api/db?action=backup", "/api/uploads", "/api/uploads/00000000-0000-0000-0000-000000000000", "/api/stock-monitoring"]) {
  const r = await get(path);
  check(`GET ${path} needs sign-in`, r.status === 401 || r.status === 403 || r.status === 404, `status=${r.status}`);
  check(`GET ${path} shows no company data`, leaks(r.text).length === 0);
}
const put = await get("/api/db", { method: "PUT", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ state: "{}", version: 1 }) });
check("saving without sign-in is refused", put.status === 401 || put.status === 403, `status=${put.status}`);

const session = await get("/api/auth/session");
let s = {};
try { s = JSON.parse(session.text); } catch { /* checked below */ }
check("session endpoint says: not signed in", session.status === 200 && s.user === null, `status=${session.status}`);
check("session endpoint shows no company data", leaks(session.text).length === 0);

const health = await get("/api/health");
check("health check shows only a status", /^\{"status":"(ok|degraded)"\}$/.test(health.text.trim()), health.text.slice(0, 60));

if (base.startsWith("https://")) {
  check("HSTS header is sent over HTTPS", Boolean(home.headers.get("strict-transport-security")));
}

console.log(failed ? `\n${failed} check(s) FAILED` : "\nAll privacy checks passed.");
process.exit(failed ? 1 : 0);
