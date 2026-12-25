/**
 * Creates the empty database named in .env (DATABASE_URL) if it does not exist.
 *
 *   npm run db:create
 *
 * It never changes or empties an existing database. Tables are created by the
 * app itself on first start. Passwords are never printed.
 */
import path from "node:path";
import { loadEnvFile } from "../lib/load-env.ts";
import { assertDbName, databaseName, withClient } from "./backup-lib.mjs";

process.on("uncaughtException", (e) => { console.error("ERROR:", e instanceof Error ? e.message : String(e)); process.exit(1); });
loadEnvFile(path.join(process.cwd(), ".env"));

const db = databaseName();
if (!db) throw new Error("Set DATABASE_URL in .env first (see .env.example).");
assertDbName(db);
await withClient("postgres", async (c) => {
  const exists = (await c.query("SELECT 1 FROM pg_database WHERE datname = $1", [db])).rows.length > 0;
  if (exists) {
    console.log(`Database ${db} already exists. Nothing changed.`);
    return;
  }
  await c.query(`CREATE DATABASE "${db}"`);
  console.log(`Database ${db} created (empty). Start the app to open the setup screen.`);
});
