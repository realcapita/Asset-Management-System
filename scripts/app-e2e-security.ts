import { chromium } from "playwright";
import { loginViaUi } from "./e2e-helpers.ts";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const results: Array<{ name: string; pass: boolean; detail?: string }> = [];
function check(name: string, pass: boolean, detail = "") {
  results.push({ name, pass, detail });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${detail ? " — " + detail : ""}`);
}

const browser = await chromium.launch({ headless: true });
const anonCtx = await browser.newContext({ baseURL: BASE }); // no cookies → anonymous
const anonApi = anonCtx.request;
const page = await browser.newPage({ baseURL: BASE });
const api = page.request;

// ---------- Authentication & authorization (anonymous) ----------

const anonSession = await anonApi.get("/api/auth/session");
const anonSessionBody = await anonSession.json().catch(() => null);
check("anonymous /api/auth/session returns no user", !anonSessionBody?.user, JSON.stringify(anonSessionBody));

const anonDb = await anonApi.get("/api/db");
check("anonymous GET /api/db returns 401", anonDb.status() === 401, `status=${anonDb.status()}`);

const anonDbTable = await anonApi.get("/api/db?action=table&table=users");
check("anonymous GET /api/db?action=table returns 401", anonDbTable.status() === 401, `status=${anonDbTable.status()}`);

const anonBackup = await anonApi.get("/api/db?action=backup");
check("anonymous GET /api/db?action=backup returns 401", anonBackup.status() === 401, `status=${anonBackup.status()}`);

const anyFileId = "00000000-0000-0000-0000-000000000000";
const anonUploadDelete = await anonApi.delete(`/api/uploads/${anyFileId}`);
check("anonymous DELETE /api/uploads/<id> returns 401", anonUploadDelete.status() === 401, `status=${anonUploadDelete.status()}`);

const anonUploadsDelete = await anonApi.delete(`/api/uploads?fileId=${anyFileId}`);
check("anonymous DELETE /api/uploads?fileId=<id> returns 401", anonUploadsDelete.status() === 401, `status=${anonUploadsDelete.status()}`);

// ---------- Security headers + CSP nonce propagation ----------
const docResponse = await page.goto(BASE, { waitUntil: "networkidle", timeout: 30000 });
const headers = docResponse?.headers() ?? {};
const cspHeader = String(headers["content-security-policy"] ?? "");
check("X-Content-Type-Options: nosniff", headers["x-content-type-options"] === "nosniff", String(headers["x-content-type-options"]));
check("X-Frame-Options: DENY", headers["x-frame-options"] === "DENY", String(headers["x-frame-options"]));
check("Referrer-Policy present", Boolean(headers["referrer-policy"]), String(headers["referrer-policy"]));
check("Permissions-Policy present", Boolean(headers["permissions-policy"]), String(headers["permissions-policy"]));
check("CSP header present with nonce", /script-src[^;]*'nonce-[^']+'/.test(cspHeader), cspHeader.slice(0, 160));
// Browsers hide nonce values from DOM getAttribute(); verify against raw HTML.
const rawRes = await api.get(BASE);
const rawHtml = await rawRes.text();
const rawCsp = String(rawRes.headers()["content-security-policy"] ?? "");
const rawNonce = rawCsp.match(/'nonce-([^']+)'/)?.[1] ?? "";
const scriptTags = rawHtml.match(/<script\b[^>]*>/gi) ?? [];
const matchingScripts = scriptTags.filter((tag) => tag.includes(`nonce="${rawNonce}"`));
check("CSP nonce present on document response", Boolean(rawNonce), `headerLen=${rawNonce.length}`);
check("all document scripts carry the response nonce", scriptTags.length > 0 && matchingScripts.length === scriptTags.length, `scripts=${scriptTags.length} matching=${matchingScripts.length}`);

// ---------- Login as Super Admin via browser ----------
await loginViaUi(page, BASE);
const sess = await (await api.get("/api/auth/session")).json();
check("login ok", sess.user?.role === "Super Admin");

// ---------- Backup endpoint (authorized) ----------
const backupRes = await api.get("/api/db?action=backup");
const backup = await backupRes.json();
check("backup returns 200", backupRes.status() === 200, `status=${backupRes.status()}`);
check("backup has _attachments envelope", backup._attachments?.format === "pids-attachments-v1", String(backup._attachments?.format));
// Physical files are absent in this environment: 0 attachments in backup is correct (nothing to attach).
check("backup state has users", Array.isArray(backup.users) && backup.users.length > 0, `users=${backup.users?.length}`);
check("backup state has products", Array.isArray(backup.products) && backup.products.length > 0, `products=${backup.products?.length}`);
check("backup state has ledger", Array.isArray(backup.ledger) && backup.ledger.length > 0, `ledger=${backup.ledger?.length}`);

// ---------- Session intact after anonymous attempts ----------
const sessionUser = await api.get("/api/auth/session");
const sessionBody = await sessionUser.text();
check("session intact after anonymous attempts", JSON.parse(sessionBody)?.user?.role === "Super Admin", `status=${sessionUser.status()} body=${sessionBody.slice(0, 200)}`);
{
  const cookies = await page.context().cookies();
  const cookieNames = cookies.map((c) => c.name).join(",");
  const withCookie = await api.get("/api/db");
  console.log("cookies:", cookieNames, "db status:", withCookie.status());
  void cookieNames;
  const state = await api.get("/api/db?action=table&table=users");
  console.log("table action status:", state.status());
}

// ---------- Attachment upload/download and access control ----------
// Storage is redirected to a disposable temp directory by the E2E runner.
{
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==", "base64");
  const uploadRes = await api.post("/api/uploads", {
    headers: { origin: BASE },
    multipart: { file: { name: "e2e-challan.png", mimeType: "image/png", buffer: png } },
  });
  const uploaded = await uploadRes.json().catch(() => ({}));
  check("authorized attachment upload", uploadRes.status() === 200 && Boolean(uploaded.file?.id), `status=${uploadRes.status()}`);
  const fileId = String(uploaded.file?.id ?? "");
  if (fileId) {
    const download = await api.get(`/api/uploads/${fileId}`);
    const bytes = Buffer.from(await download.body());
    check("authorized attachment download", download.status() === 200 && bytes.length === png.length, `status=${download.status()} bytes=${bytes.length}`);
    const anonDownload = await anonCtx.request.get(`/api/uploads/${fileId}`);
    check("anonymous attachment download rejected", anonDownload.status() === 401, `status=${anonDownload.status()}`);
    const badUpload = await api.post("/api/uploads", {
      headers: { origin: BASE },
      multipart: { file: { name: "fake.png", mimeType: "image/png", buffer: Buffer.from("not a png") } },
    });
    check("invalid file signature rejected", badUpload.status() === 400, `status=${badUpload.status()}`);
    const del = await api.delete(`/api/uploads/${fileId}`, { headers: { origin: BASE } });
    check("uploader can delete own attachment", del.ok(), `status=${del.status()}`);
  }
}

await anonCtx.close();
await browser.close();
console.log(`\n===== SECURITY RESULTS: ${results.filter((r) => r.pass).length}/${results.length} passed =====`);
process.exit(results.every((r) => r.pass) ? 0 : 1);
