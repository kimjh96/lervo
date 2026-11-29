import { createHash } from "node:crypto";
import { constants, createReadStream, lstatSync } from "node:fs";
import { chmod, copyFile, lstat, mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { resolve } from "node:path";

import { resolveProjectPaths } from "@lervo/project";
import { openReadOnlyProjectStorage } from "@lervo/project-storage";
import { openSqliteDatabase, SQLITE_BUSY_TIMEOUT_MS } from "@lervo/sqlite-connection";

import { CARRIED_ENTRIES, dataDirectory, STAGING_ENTRY } from "./node-history-move-layout.js";

export interface EventHead {
  seq: number;
  eventHash: string;
}

export interface CasStagingResult {
  objects: number;
  copiedObjects: number;
  copiedBytes: number;
}

const OBJECT_NAME = /^[a-f0-9]{62}$/u;
const PREFIX_NAME = /^[a-f0-9]{2}$/u;

export function stagingDirectory(targetRoot: string): string {
  return resolve(dataDirectory(targetRoot), STAGING_ENTRY);
}

async function exists(path: string): Promise<boolean> {
  return (await lstat(path).catch(() => null)) !== null;
}

async function fileSha256(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** Every object hash of a CAS root, with its prefix directory mode. */
export async function listCasObjects(casRoot: string): Promise<Map<string, number>> {
  const objects = new Map<string, number>();
  const root = resolve(casRoot, "sha256");
  const prefixes = await readdir(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  for (const prefix of prefixes.filter((name) => PREFIX_NAME.test(name)).sort()) {
    const mode = (await stat(resolve(root, prefix))).mode & 0o777;
    for (const name of await readdir(resolve(root, prefix)))
      if (OBJECT_NAME.test(name)) objects.set(`${prefix}${name}`, mode);
  }
  return objects;
}

function objectPath(casRoot: string, hash: string): string {
  return resolve(casRoot, "sha256", hash.slice(0, 2), hash.slice(2));
}

/**
 * Copies into `stagedCas` every object of `sourceCas` it lacks. Each copy is hashed before it
 * takes its name, so a staged object is always the content its name promises. Content addressing
 * makes the copy safe outside the freeze: an object never changes once written.
 */
export async function stageCasObjects(
  sourceCas: string,
  stagedCas: string,
): Promise<CasStagingResult> {
  await mkdir(resolve(stagedCas, "sha256"), { recursive: true, mode: 0o755 });
  await mkdir(resolve(stagedCas, ".tmp"), { recursive: true, mode: 0o700 });
  const objects = await listCasObjects(sourceCas);
  const result: CasStagingResult = { objects: objects.size, copiedObjects: 0, copiedBytes: 0 };
  for (const [hash, prefixMode] of objects) {
    const destination = objectPath(stagedCas, hash);
    if (await exists(destination)) continue;
    const source = objectPath(sourceCas, hash);
    const metadata = await lstat(source);
    if (!metadata.isFile()) throw new Error("A CAS object is not a regular file.");
    await mkdir(resolve(destination, ".."), { recursive: true, mode: prefixMode });
    const temporary = resolve(stagedCas, ".tmp", `${hash}.${process.pid}`);
    await copyFile(source, temporary, constants.COPYFILE_FICLONE);
    if ((await fileSha256(temporary)) !== hash) {
      await rm(temporary, { force: true });
      throw new Error("A copied CAS object does not match its hash.");
    }
    await chmod(temporary, metadata.mode & 0o777);
    await rename(temporary, destination);
    result.copiedObjects += 1;
    result.copiedBytes += metadata.size;
  }
  return result;
}

/** The newest event of a database, read without the project layout. */
export function readEventHead(databasePath: string): EventHead | null {
  const database = openSqliteDatabase(databasePath, { busyTimeoutMs: 0, readOnly: true });
  try {
    const row = database
      .prepare("SELECT seq, event_hash FROM events ORDER BY seq DESC LIMIT 1")
      .get() as { seq?: unknown; event_hash?: unknown } | undefined;
    if (row === undefined) return null;
    if (typeof row.seq !== "number" || typeof row.event_hash !== "string")
      throw new Error("The event head row is invalid.");
    return { seq: row.seq, eventHash: row.event_hash };
  } finally {
    database.close();
  }
}

/**
 * Takes and releases the write lock of a database. A writer checks the history-move marker under
 * that lock, so once this returns, every commit that did not see the marker has finished.
 */
export function drainEventWriters(databasePath: string): void {
  // Opening a missing database would create one; a checkout without a store has no writer to drain.
  if (lstatSync(databasePath, { throwIfNoEntry: false }) === undefined) return;
  const database = openSqliteDatabase(databasePath, { busyTimeoutMs: SQLITE_BUSY_TIMEOUT_MS });
  try {
    database.exec("BEGIN IMMEDIATE; ROLLBACK;");
  } finally {
    database.close();
  }
}

/**
 * Snapshots the source events into the target. `VACUUM INTO` writes one transactionally
 * consistent copy, as the ADR-0470 activation backup does, and runs on every supported Node,
 * which `DatabaseSync.backup` (Node 22.16) does not. The copy takes its name only when complete.
 */
export async function copyCarriedFiles(sourceRoot: string, targetRoot: string): Promise<void> {
  const source = resolveProjectPaths(sourceRoot);
  const target = dataDirectory(targetRoot);
  const staging = stagingDirectory(targetRoot);
  for (const name of CARRIED_ENTRIES)
    if (await exists(resolve(target, name)))
      throw new Error("A carried entry's place in the target is occupied.");
  if (await exists(source.eventDatabase)) {
    const snapshot = resolve(staging, "events.sqlite");
    await rm(snapshot, { force: true });
    const database = openSqliteDatabase(source.eventDatabase, {
      busyTimeoutMs: SQLITE_BUSY_TIMEOUT_MS,
      readOnly: true,
    });
    try {
      database.prepare("VACUUM INTO ?").run(snapshot);
    } finally {
      database.close();
    }
    await chmod(snapshot, (await stat(source.eventDatabase)).mode & 0o777);
    await rename(snapshot, resolve(target, "events.sqlite"));
  }
  for (const name of ["event-contract.json", "effect-notices.json", "report-storage.json"]) {
    const from = resolve(source.data, name);
    if (!(await exists(from))) continue;
    const temporary = resolve(staging, name);
    await copyFile(from, temporary);
    await chmod(temporary, (await stat(from)).mode & 0o777);
    await rename(temporary, resolve(target, name));
  }
  await rename(resolve(staging, "cas"), resolve(target, "cas"));
}

/** The conservative ADR-0658 reference rule: any SHA-256 the record text names. */
function casReferences(text: string): string[] {
  return [...text.matchAll(/(?:sha256:|lervo-cas:\/\/sha256\/)([a-f0-9]{64})/gu)].map(
    (match) => match[1]!,
  );
}

/**
 * Every CAS object a carried event names, and the source holds, exists in the target. A named hash
 * the source does not hold is an event hash or content hash, not a stored object.
 */
export async function missingCarriedReferences(
  sourceRoot: string,
  targetRoot: string,
): Promise<number> {
  const source = await listCasObjects(resolveProjectPaths(sourceRoot).cas);
  const target = await listCasObjects(resolveProjectPaths(targetRoot).cas);
  const database = openSqliteDatabase(resolveProjectPaths(targetRoot).eventDatabase, {
    busyTimeoutMs: 0,
    readOnly: true,
  });
  const missing = new Set<string>();
  try {
    const page = database.prepare(
      "SELECT seq, payload_json FROM events WHERE seq > ? ORDER BY seq LIMIT 1000",
    );
    for (let after = 0; ;) {
      const rows = page.all(after) as Array<{ seq: number; payload_json: string }>;
      if (rows.length === 0) break;
      for (const row of rows)
        for (const hash of casReferences(row.payload_json))
          if (source.has(hash) && !target.has(hash)) missing.add(hash);
      after = rows.at(-1)!.seq;
    }
  } finally {
    database.close();
  }
  return missing.size;
}

/** The carried store's full chain and SQLite structure, verified through a read-only handle. */
export async function verifyCarriedStore(
  targetRoot: string,
  projectId: string,
): Promise<EventHead | null> {
  const storage = await openReadOnlyProjectStorage(targetRoot);
  try {
    if (storage.manifest.projectId !== projectId)
      throw new Error("The target manifest names another project.");
    storage.events.verifyIntegrity();
    const head = storage.events.latest();
    return head === null ? null : { seq: head.seq, eventHash: head.eventHash };
  } finally {
    await storage.close();
  }
}
