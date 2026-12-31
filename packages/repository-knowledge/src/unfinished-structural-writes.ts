import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { join, posix, relative, resolve } from "node:path";

import { replaceFile } from "@lervo/filesystem-durability";
import { lervoRelativePaths } from "@lervo/project";

import { allInOrder } from "./all-in-order.js";
import { fileHash } from "./file-placement.js";
import { materializationOwnerAlive } from "./materialization-owner.js";
import type { KnowledgeMigrationOperation } from "./types.js";

/** The folder of one write names its process, so a later write knows whether it still runs. */
const WRITE_FOLDER_PREFIX = "apply-";
const WRITE_FOLDER = new RegExp(`^${WRITE_FOLDER_PREFIX}(?<pid>[1-9][0-9]*)-[^-]+$`, "u");
const WRITE_RECORD_NAME = "writes.json";
const WRITE_RECORD_VERSION = 1;
const HASH = /^sha256:[a-f0-9]{64}$/u;

/** One file of a generation being written, with the hashes of the bytes in it that are Lervo's own. */
export interface StructuralWriteFile {
  path: string;
  hashes: string[];
}

/** Makes the folder one write stages its files in and moves the replaced ones to. */
export async function createStructuralWriteFolder(root: string): Promise<string> {
  const parent = resolve(root, lervoRelativePaths.knowledgeState);
  await mkdir(parent, { recursive: true });
  return mkdtemp(join(parent, `${WRITE_FOLDER_PREFIX}${process.pid}-`));
}

/**
 * Records which bytes of a write are Lervo's. It is written after the last file is staged and
 * before the first one is swapped, so a folder without a record belongs to a write that changed
 * nothing. It names the files that stay as they are too: while the manifest is being swapped, no
 * other record says that they are Lervo's. Bytes that may be a person's are left out (ADR-0933).
 */
export async function recordStructuralWrite(
  folder: string,
  operations: readonly KnowledgeMigrationOperation[],
): Promise<void> {
  const files = operations.map((operation): StructuralWriteFile => {
    const replaced =
      operation.replacesLervoBytes === true ? operation.expectedCurrentHash : undefined;
    return {
      path: operation.path,
      hashes: [
        ...(replaced === undefined ? [] : [replaced]),
        ...(operation.action === "delete" ? [] : [operation.desiredHash]),
      ],
    };
  });
  await replaceFile(
    resolve(folder, WRITE_RECORD_NAME),
    `${JSON.stringify({ schemaVersion: WRITE_RECORD_VERSION, files })}\n`,
  );
}

function isInsideRepository(path: string): boolean {
  return path !== "" && !posix.isAbsolute(path) && !posix.normalize(path).startsWith("..");
}

function isWriteFile(value: unknown): value is StructuralWriteFile {
  const file = value as Partial<StructuralWriteFile> | null;
  return (
    typeof file?.path === "string" &&
    isInsideRepository(file.path) &&
    Array.isArray(file.hashes) &&
    file.hashes.every((hash) => typeof hash === "string" && HASH.test(hash))
  );
}

/** `unreadable` grants nothing, and its folder stays because nobody can tell what it holds. */
type WriteRecord = StructuralWriteFile[] | "none" | "unreadable";

async function readRecord(folder: string): Promise<WriteRecord> {
  let text: string;
  try {
    text = await readFile(resolve(folder, WRITE_RECORD_NAME), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "none";
    throw error;
  }
  try {
    const record = JSON.parse(text) as { schemaVersion?: unknown; files?: unknown } | null;
    return record?.schemaVersion === WRITE_RECORD_VERSION &&
      Array.isArray(record.files) &&
      record.files.every(isWriteFile)
      ? record.files
      : "unreadable";
  } catch (error) {
    if (error instanceof SyntaxError) return "unreadable";
    throw error;
  }
}

async function writeFolders(root: string): Promise<{ folder: string; pid: number }[]> {
  const parent = resolve(root, lervoRelativePaths.knowledgeState);
  try {
    return (await readdir(parent, { withFileTypes: true })).flatMap((entry) => {
      const pid = entry.isDirectory() ? WRITE_FOLDER.exec(entry.name)?.groups?.pid : undefined;
      return pid === undefined ? [] : [{ folder: resolve(parent, entry.name), pid: Number(pid) }];
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/**
 * What the records of writes that never ended name. The generation manifest is swapped like any
 * other file, so after a kill it can be gone, or name other bytes than a page holds.
 */
export async function unfinishedStructuralWrites(root: string): Promise<StructuralWriteFile[]> {
  const records = await allInOrder(
    (await writeFolders(root)).map(({ folder }) => readRecord(folder)),
  );
  return records.flatMap((record) => (typeof record === "string" ? [] : record));
}

/** Whether every file in the folder holds bytes its record names as Lervo's. */
async function holdsOnlyLervoBytes(folder: string): Promise<boolean> {
  const record = await readRecord(folder);
  if (typeof record === "string") return record === "none";
  const known = new Set<string | null>(record.flatMap(({ hashes }) => hashes));
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    const file = join(entry.parentPath, entry.name);
    if (entry.isDirectory() || file === resolve(folder, WRITE_RECORD_NAME)) continue;
    if (!known.has(await fileHash(file))) return false;
  }
  return true;
}

/** The folders of writes whose process ended before it could delete them. */
async function endedWriteFolders(root: string): Promise<string[]> {
  return (await writeFolders(root)).flatMap(({ folder, pid }) =>
    pid === process.pid || materializationOwnerAlive(pid) ? [] : [folder],
  );
}

/**
 * Deletes the folders of writes whose process ended before it could. One that holds anything else
 * than Lervo's bytes stays, because it may be the only place of a person's save.
 */
export async function discardUnfinishedStructuralWrites(root: string): Promise<void> {
  for (const folder of await endedWriteFolders(root))
    if (await holdsOnlyLervoBytes(folder)) await rm(folder, { recursive: true, force: true });
}

/** The folders that stay for what they may hold of a person's, by their paths in the repository. */
export async function keptStructuralWriteFolders(root: string): Promise<string[]> {
  const kept: string[] = [];
  for (const folder of await endedWriteFolders(root))
    if (!(await holdsOnlyLervoBytes(folder))) kept.push(relative(root, folder));
  return kept.sort();
}
