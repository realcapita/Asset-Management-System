import fs from "node:fs";
import path from "node:path";

/**
 * Loads `.env` values into process.env without overwriting values that are
 * already set (existing environment wins over file). Missing file is a no-op.
 *
 * Callers must invoke this BEFORE building connection strings or spawning
 * anything that reads process.env. CLI entry points only — lib/pg-env.ts is
 * import-safe and stays pure for the server graph (Turbopack static analysis).
 */
export function loadEnvFile(file = path.join(process.cwd(), ".env")): void {
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    return; // No .env in this workspace; callers rely on process.env.
  }
  for (const rawLine of text.split(/\r?\n/)) {
    const key = rawLine.trim().split("=")[0]?.trim() ?? "";
    if (!key || process.env[key] !== undefined) continue;
    const eq = rawLine.indexOf("=");
    if (eq < 0) continue;
    let value = rawLine.slice(eq + 1).trim();
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1);
    }
    if (value) process.env[key] = value;
  }
}
