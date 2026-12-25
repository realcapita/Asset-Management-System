import { assertPostgresRuntimeConfig } from "./db-mode.ts";
import type { AttachmentMetadata } from "./db-pg.ts";
import type { ExpectedVersion, StateTransform } from "./state-save.ts";

async function pg() {
  assertPostgresRuntimeConfig();
  const mod = await import("./db-pg.ts");
  await mod.initializeSchema();
  return mod;
}

/** Lightweight database connectivity check for deployment health probes. */
export async function pingDatabase(): Promise<boolean> {
  const db = await pg();
  await db.queryOne("SELECT 1 AS ok");
  return true;
}

export async function loadState(): Promise<{ json: string; version: number } | null> {
  return (await pg()).loadState();
}

export async function saveState(json: string, expectedVersion: ExpectedVersion, transform?: StateTransform) {
  return (await pg()).saveState(json, expectedVersion, transform);
}

export async function saveStateWithAttachmentMetadata(
  json: string,
  expectedVersion: ExpectedVersion,
  attachmentMetadata: readonly AttachmentMetadata[],
) {
  return (await pg()).saveStateWithAttachmentMetadata(json, expectedVersion, [...attachmentMetadata]);
}

export async function readUsers() {
  return (await pg()).readUsers();
}

export async function initializeAppState(seedJson: string): Promise<void> {
  await (await pg()).initializeAppState(seedJson);
}
