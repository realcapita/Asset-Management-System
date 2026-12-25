/**
 * Creates a clean handover zip of the committed project.
 *
 *   npm run handover-zip                 -> ../handover-zip/real-capita-ims-<date>.zip
 *   npm run handover-zip -- --out FILE   -> another place
 *
 * Uses `git archive` of the last commit, so it contains only tracked files:
 * no .env, node_modules, .next, uploads (data/), backups, logs or git history.
 * Uncommitted changes are NOT included (commit first). The zip is checked
 * after it is made.
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

process.on("uncaughtException", (e) => { console.error("ERROR:", e instanceof Error ? e.message : String(e)); process.exit(1); });

const ROOT = process.cwd();
const i = process.argv.indexOf("--out");
const day = new Date().toISOString().slice(0, 10);
const out = path.resolve(i > 0 ? process.argv[i + 1] : path.join(ROOT, "..", "handover-zip", `real-capita-ims-${day}.zip`));
fs.mkdirSync(path.dirname(out), { recursive: true });
if (fs.existsSync(out)) throw new Error(`${out} already exists. Choose another name with --out.`);

const dirty = spawnSync("git", ["status", "--porcelain"], { cwd: ROOT, encoding: "utf8" });
if (dirty.status !== 0) throw new Error("git is needed to make the handover zip.");
if (dirty.stdout.trim()) console.log("Note: there are uncommitted changes; they are NOT in the zip.");

const r = spawnSync("git", ["archive", "--format=zip", "--prefix=real-capita-ims/", "-o", out, "HEAD"], { cwd: ROOT, encoding: "utf8" });
if (r.status !== 0) throw new Error(`git archive failed: ${r.stderr}`);

// Check the contents.
const { unzipSync } = createRequire(import.meta.url)("fflate");
const all = [];
unzipSync(new Uint8Array(fs.readFileSync(out)), { filter: (f) => { all.push(f.name); return false; } });
const forbidden = [
  /(^|\/)\.env($|\.(?!example$))/, /(^|\/)node_modules\//, /(^|\/)\.next\//, /^real-capita-ims\/data\//,
  /^real-capita-ims\/backups\//, /(^|\/)\.git\//, /\.log$/, /(^|\/)\.claude\//, /\.dump$/,
];
const bad = all.filter((n) => forbidden.some((re) => re.test(n)));
if (bad.length) throw new Error(`The zip contains files that must not be handed over: ${bad.slice(0, 10).join(", ")}`);
for (const must of ["real-capita-ims/package.json", "real-capita-ims/README.md", "real-capita-ims/DEPLOYMENT.md", "real-capita-ims/USER_MANUAL.md", "real-capita-ims/.env.example"]) {
  if (!all.includes(must)) throw new Error(`The zip is missing ${must}`);
}
const size = (fs.statSync(out).size / 1024 / 1024).toFixed(2);
console.log(`Handover zip ready: ${out}`);
console.log(`  ${all.filter((n) => !n.endsWith("/")).length} files, ${size} MB. No .env, node_modules, .next, uploads, backups or git history.`);
