import { lstat, readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { inOneOrder } from "@lervo/name-order-contract";

import { EVENT_WRITER_BACKUP_DIRECTORY } from "./event-writer-activation-backup.js";

/** One `schema-<n>` directory; only a verified one can be the rollback point or be dated. */
export interface EventWriterBackupEntry {
  name: string;
  version: number;
  /** Device and inode of the directory, bound by the plan and checked again before removal. */
  identity: string;
  bytes: number;
  /** From `backup.json`; null when the backup is not verified. */
  createdAt: string | null;
  verified: boolean;
  /** The full copy of the event store that an activation before 2026-12-23 left in it. */
  databaseCopy: EventWriterBackupFile | null;
}

export interface EventWriterBackupFile {
  /** Device and inode of the file. */
  identity: string;
  bytes: number;
}

/** A `.retired-*` directory an interrupted removal left behind. */
export interface RetiredEventWriterBackup {
  name: string;
  identity: string;
  bytes: number;
}

export type EventWriterBackupInventory =
  | { root: "absent" }
  | { root: "unsafe" }
  | { root: "directory"; backups: EventWriterBackupEntry[]; retired: RetiredEventWriterBackup[] };

/** The full copy of the event store inside a backup that an earlier release wrote. */
export const EVENT_WRITER_BACKUP_DATABASE = "events.sqlite";
const BACKUP_FILES = new Set([EVENT_WRITER_BACKUP_DATABASE, "event-contract.json", "backup.json"]);
/** 1 also recorded a copy of the event database; 2 keeps the writer coordinate only. */
const BACKUP_RECORD_VERSIONS: readonly unknown[] = [1, 2];
/** The directory holds one backup per activated version; more entries are not Lervo's layout. */
const MAXIMUM_ENTRIES = 256;
const RETIRED_NAME = /^\.retired-schema-[1-9][0-9]{0,3}-[0-9a-f-]{36}$/u;

async function lstatOrNull(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

/** Every component from the repository root down must be a real directory, never a link. */
export async function eventWriterBackupRoot(
  repositoryRoot: string,
): Promise<"absent" | "unsafe" | "directory"> {
  let path = repositoryRoot;
  for (const component of EVENT_WRITER_BACKUP_DIRECTORY.split("/")) {
    path = resolve(path, component);
    const info = await lstatOrNull(path);
    if (info === null) return "absent";
    if (info.isSymbolicLink() || !info.isDirectory()) return "unsafe";
  }
  return "directory";
}

/** Regular files of the backup layout only; a link, a subdirectory or a foreign name rejects it. */
async function backupFiles(directory: string): Promise<Map<string, EventWriterBackupFile> | null> {
  const files = new Map<string, EventWriterBackupFile>();
  for (const name of await readdir(directory)) {
    if (!BACKUP_FILES.has(name)) return null;
    const info = await lstat(resolve(directory, name));
    if (info.isSymbolicLink() || !info.isFile()) return null;
    files.set(name, { identity: `${info.dev}:${info.ino}`, bytes: info.size });
  }
  return files;
}

/**
 * ADR-0470's `backup.json` with the coordinate it declares: a copied one is present and parses.
 * A failed check leaves the backup unverified. A database copy is not part of it, since no
 * rollback reads one.
 */
async function verifiedCreatedAt(
  directory: string,
  version: number,
  files: ReadonlyMap<string, EventWriterBackupFile>,
): Promise<string | null> {
  if (!files.has("backup.json")) return null;
  try {
    const record = JSON.parse(await readFile(resolve(directory, "backup.json"), "utf8")) as Record<
      string,
      unknown
    >;
    if (
      !BACKUP_RECORD_VERSIONS.includes(record.schemaVersion) ||
      record.kind !== "event_writer_activation_backup" ||
      record.targetEventSchemaVersion !== version ||
      typeof record.createdAt !== "string" ||
      Number.isNaN(Date.parse(record.createdAt))
    )
      return null;
    const kept = files.has("event-contract.json");
    if (record.coordinate !== (kept ? "copied" : "absent")) return null;
    if (kept) JSON.parse(await readFile(resolve(directory, "event-contract.json"), "utf8"));
    return record.createdAt;
  } catch {
    return null;
  }
}

/**
 * Read-only inventory of `.lervo/data/event-writer-backups`. Entries that are not a `schema-<n>`
 * or `.retired-schema-<n>-<uuid>` directory, such as an activation's `.preparing-*` directory,
 * are not listed and therefore never touched.
 */
export async function readEventWriterBackupInventory(
  repositoryRoot: string,
): Promise<EventWriterBackupInventory> {
  const root = await eventWriterBackupRoot(repositoryRoot);
  if (root !== "directory") return { root };
  const directory = resolve(repositoryRoot, EVENT_WRITER_BACKUP_DIRECTORY);
  const entries = await readdir(directory, { withFileTypes: true });
  if (entries.length > MAXIMUM_ENTRIES) return { root: "unsafe" };
  const backups: EventWriterBackupEntry[] = [];
  const retired: RetiredEventWriterBackup[] = [];
  for (const entry of entries) {
    const match = /^schema-([1-9][0-9]{0,3})$/u.exec(entry.name);
    if (match === null && !RETIRED_NAME.test(entry.name)) continue;
    const path = resolve(directory, entry.name);
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isDirectory()) continue;
    const files = await backupFiles(path);
    const identity = `${info.dev}:${info.ino}`;
    if (match === null) {
      if (files !== null) retired.push({ name: entry.name, identity, bytes: total(files) });
      continue;
    }
    const version = Number(match[1]);
    const createdAt = files === null ? null : await verifiedCreatedAt(path, version, files);
    backups.push({
      name: entry.name,
      version,
      identity,
      bytes: files === null ? 0 : total(files),
      createdAt,
      verified: createdAt !== null,
      databaseCopy: files?.get(EVENT_WRITER_BACKUP_DATABASE) ?? null,
    });
  }
  backups.sort((left, right) => left.version - right.version);
  retired.sort((left, right) => inOneOrder(left.name, right.name));
  return { root: "directory", backups, retired };
}

function total(files: ReadonlyMap<string, EventWriterBackupFile>): number {
  let bytes = 0;
  for (const file of files.values()) bytes += file.bytes;
  return bytes;
}
