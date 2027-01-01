import { lstat, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  openSqliteDatabase,
  restrictSqliteFileToOwner,
  SQLITE_BUSY_TIMEOUT_MS,
} from "@lervo/sqlite-connection";

import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import {
  createForegroundShareClassTable,
  recordForegroundShareRefusal,
  type ForegroundShareClass,
} from "./foreground-share-fairness.js";
import { sqliteRows } from "./sqlite-row.js";

/** The file every reader of the host's admission opens. */
export const ADMISSION_DATABASE_NAME = "admission.sqlite";

/** The host's one admission authority, shared by every repository's resident. */
export function admissionDirectory(directory: string | undefined): string {
  return directory ?? resolve(homedir(), ".lervo", "state", "knowledge-provider-admission");
}

/**
 * Opens the private admission database and brings an older one up to the current tables. A
 * statement waits `busyTimeoutMs` for another process's lock, and blocks the event loop meanwhile.
 */
export async function openAdmissionDatabase(
  directory: string,
  busyTimeoutMs = SQLITE_BUSY_TIMEOUT_MS,
): Promise<DatabaseSync> {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const parent = await lstat(directory);
  if (!parent.isDirectory() || parent.isSymbolicLink())
    throw new KnowledgeConvergenceRuntimeError("knowledge_authority_unavailable");
  const path = resolve(directory, ADMISSION_DATABASE_NAME);
  try {
    const file = await lstat(path);
    if (!file.isFile() || file.isSymbolicLink())
      throw new KnowledgeConvergenceRuntimeError("knowledge_authority_unavailable");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const db = openSqliteDatabase(path, { busyTimeoutMs });
  restrictSqliteFileToOwner(path);
  // Each commit would otherwise make a journal file and remove it. On macOS each of the two wakes the
  // file event service on its own, and this is the host's most written database (pli_c5218330). A
  // journal that stays is as safe, and a connection that does not ask for it works beside it.
  db.exec("PRAGMA journal_mode = PERSIST;");
  db.exec(`CREATE TABLE IF NOT EXISTS requests (
    repository_hash TEXT PRIMARY KEY, owner_pid INTEGER NOT NULL, requested_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL, provider TEXT, purpose TEXT, nonce TEXT, acquired_at INTEGER, expires_at INTEGER
  ); CREATE TABLE IF NOT EXISTS provider_pauses (
    provider TEXT PRIMARY KEY, reason TEXT NOT NULL, observation_hash TEXT NOT NULL,
    observed_at INTEGER NOT NULL, reset_at INTEGER
  )`);
  const requestColumns = sqliteRows(db.prepare("PRAGMA table_info(requests)").all());
  if (!requestColumns.some((row) => row.name === "provider"))
    db.exec("ALTER TABLE requests ADD COLUMN provider TEXT");
  if (!requestColumns.some((row) => row.name === "purpose"))
    db.exec("ALTER TABLE requests ADD COLUMN purpose TEXT");
  db.exec(
    "CREATE TABLE IF NOT EXISTS provider_recoveries(provider TEXT PRIMARY KEY, observation_hash TEXT NOT NULL, observed_at INTEGER NOT NULL)",
  );
  const pauseColumns = sqliteRows(db.prepare("PRAGMA table_info(provider_pauses)").all());
  if (!pauseColumns.some((row) => row.name === "reprobe_attempts"))
    db.exec("ALTER TABLE provider_pauses ADD COLUMN reprobe_attempts INTEGER NOT NULL DEFAULT 0");
  if (!pauseColumns.some((row) => row.name === "last_reprobe_at"))
    db.exec("ALTER TABLE provider_pauses ADD COLUMN last_reprobe_at INTEGER");
  if (!pauseColumns.some((row) => row.name === "answered_at"))
    db.exec("ALTER TABLE provider_pauses ADD COLUMN answered_at INTEGER");
  if (!pauseColumns.some((row) => row.name === "answered_tries"))
    db.exec("ALTER TABLE provider_pauses ADD COLUMN answered_tries INTEGER NOT NULL DEFAULT 0");
  if (!pauseColumns.some((row) => row.name === "last_answered_try_at"))
    db.exec("ALTER TABLE provider_pauses ADD COLUMN last_answered_try_at INTEGER");
  // ADR-0810: the share keeps no grant time, so the table of the 15-minute spacing goes. An older
  // CLI on the host that still writes it creates it again; nothing here reads it.
  db.exec("DROP TABLE IF EXISTS foreground_share");
  createForegroundShareClassTable(db);
  return db;
}

/**
 * ADR-0755: work that waits for the foreground share without asking admission, because it would
 * be refused, says so here, so the share does not go to another class twice while it waits.
 */
export async function recordForegroundShareWait(input: {
  shareClass: ForegroundShareClass;
  directory?: string;
  now?: Date;
}): Promise<void> {
  const db = await openAdmissionDatabase(admissionDirectory(input.directory));
  try {
    recordForegroundShareRefusal(db, input.shareClass, (input.now ?? new Date()).getTime());
  } finally {
    db.close();
  }
}
