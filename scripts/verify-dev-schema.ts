import { loadEnvFile } from "../lib/load-env.ts";
import { pgBaseUrl, describePgDatabase } from "../lib/pg-env.ts";
import { Pool } from "pg";

loadEnvFile();
const dbUrl = new URL(pgBaseUrl().toString());
dbUrl.pathname = "/real_capital_ims_dev";
console.log("connecting to:", describePgDatabase(dbUrl.toString()));

const pool = new Pool({ connectionString: dbUrl.toString(), statement_timeout: 10000 });
const tables = await pool.query<{ table_name: string }>(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name`);
console.log("table count:", tables.rows.length);
console.log("tables:", tables.rows.map((r) => r.table_name).join(","));

const expected = ["adjustments","app_state","approvals","asset_history","assets","audit","companies","credentials","counters","damages","departments","employee_transfers","employees","issue_lines","issues","ledger","products","receipt_lines","receipts","return_allocs","return_lines","returns","role_permissions","sessions","settings","setup_limits","uploaded_files","users","vendors"];
const actual = new Set(tables.rows.map((r) => r.table_name));
const missing = expected.filter((t) => !actual.has(t));
console.log("missing vs expected:", missing);

const state = await pool.query<{ version: string; json: unknown }>("SELECT version, json FROM app_state WHERE id = 1");
if (state.rows.length === 0) {
  console.log("app_state rows: 0");
} else {
  const j = typeof state.rows[0].json === "string" ? JSON.parse(state.rows[0].json) : state.rows[0].json as Record<string, unknown>;
  const users = (j.users as Array<{ name: string; role: string; active: boolean }> | undefined) ?? [];
  console.log(`app_state: version=${state.rows[0].version} users=${users.length} keys=${Object.keys(j).length}`);
  console.log("users:", users.map((u) => `${u.name}[${u.role}${u.active ? "" : ",inactive"}]`).join(" | ") || "(none)");
}
const userCount = await pool.query<{ c: number }>("SELECT COUNT(*)::int AS c FROM users");
const empCount = await pool.query<{ c: number }>("SELECT COUNT(*)::int AS c FROM employees");
const upCount = await pool.query<{ c: number }>("SELECT COUNT(*)::int AS c FROM uploaded_files");
const receiptCount = await pool.query<{ c: number }>("SELECT COUNT(*)::int AS c FROM receipts");
console.log("users:", userCount.rows[0].c, "| employees:", empCount.rows[0].c, "| uploaded_files:", upCount.rows[0].c, "| receipts:", receiptCount.rows[0].c);
const idx = await pool.query<{ i: string[] }>("SELECT array_agg(indexname ORDER BY indexname) AS i FROM pg_indexes WHERE schemaname='public'");
console.log("indexes:", idx.rows[0].i.length);
await pool.end();
