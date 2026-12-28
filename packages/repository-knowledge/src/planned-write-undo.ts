import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, relative, resolve } from "node:path";

import { syncDirectory } from "@lervo/filesystem-durability";

import { fileHash, moveAside, placeIfFree } from "./file-placement.js";
import { sha256 } from "./integrity.js";
import { keepSave } from "./kept-saves.js";
import { pruneEmptyParents } from "./safe-parent-directories.js";

const SCRATCH_PARENT = ".lervo/state/knowledge";
const SCRATCH_PREFIX = "undo-";
/** Says which path each file an undo took out belongs to, and what the effect had written there. */
const RECORD_NAME = ".lervo-undo.json";
const TAKEN_OUT = /^written-(\d+)$/u;

/**
 * What an effect leaves at each path it changes: the identity of the content (`sha256:` of a
 * file's bytes, or `linkIdentity`), or null for a path it removes. An effect names this before it
 * writes, because afterwards the disk cannot tell Lervo's bytes from a person's.
 */
export type PlannedWrites = ReadonlyMap<string, string | null>;

/**
 * Writes what an effect planned. It calls `onWritesKept` as soon as a failure from there on would
 * leave its writes in place. An apply that fails without that call wrote nothing or put its files
 * back, so the planned bytes at a path are then someone else's, and nothing may undo them.
 */
export type EffectApply<T> = (onWritesKept: () => void) => Promise<T>;

/** What a path holds: a file with its permission bits, or a symbolic link. */
export type PathContent =
  { kind: "file"; bytes: Uint8Array; mode: number } | { kind: "link"; target: string };

export function linkIdentity(target: string): string {
  return `link:${target}`;
}

/** Reads what a path holds, or null when nothing is there. A folder fails with its own error. */
export async function readPathContent(path: string): Promise<PathContent | null> {
  try {
    const stats = await lstat(path);
    return stats.isSymbolicLink()
      ? { kind: "link", target: await readlink(path) }
      : { kind: "file", bytes: await readFile(path), mode: stats.mode & 0o777 };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

function identity(content: PathContent | null): string | null {
  if (content === null) return null;
  return content.kind === "link" ? linkIdentity(content.target) : sha256(content.bytes);
}

async function placeCopy(content: PathContent, path: string): Promise<void> {
  if (content.kind === "link") return symlink(content.target, path);
  await writeFile(path, content.bytes, { flag: "wx" });
  await chmod(path, content.mode);
}

interface PlannedWriteUndo {
  /** Relative to the repository root. */
  path: string;
  written: string | null;
  before: PathContent | null;
}

/** Puts one path back. Answers false when it holds a save that is neither side of the effect. */
async function undoWrite(
  root: string,
  scratch: string,
  index: number,
  { path, written, before }: PlannedWriteUndo,
): Promise<boolean> {
  const target = resolve(root, path);
  const now = identity(await readPathContent(target));
  if (now === identity(before)) return true;
  if (now !== null && now !== written) return false;
  // The copy is written while the path still holds something, so a full disk leaves it as it is.
  const copy = resolve(scratch, `before-${index}`);
  if (before !== null) await placeCopy(before, copy);
  if (now !== null) {
    // The name `TAKEN_OUT` reads.
    const aside = resolve(scratch, `written-${index}`);
    // A save that arrived between the look and the move goes back.
    if ((await moveAside(target, aside)) && identity(await readPathContent(aside)) !== written) {
      if (!(await placeIfFree(aside, target))) await keepSave(root, aside, path);
      return false;
    }
  }
  return before === null || placeIfFree(copy, target);
}

/** Written before the first move, so a file that was taken out always has its path on record. */
async function writeUndoRecord(scratch: string, files: readonly PlannedWriteUndo[]): Promise<void> {
  const writes = files.map(({ path, written }) => ({ path, written }));
  await writeFile(
    resolve(scratch, RECORD_NAME),
    `${JSON.stringify({ schemaVersion: 1, writes })}\n`,
    { flag: "wx", mode: 0o600, flush: true },
  );
  await syncDirectory(scratch);
}

/**
 * Puts an effect's paths back to what they held before it, and answers the paths it left alone. A
 * path is replaced only while it holds exactly what the effect planned to write, or nothing.
 * Anything else is a save someone made meanwhile: it stays where it is.
 */
export async function undoPlannedWrites(
  repositoryRoot: string,
  files: readonly PlannedWriteUndo[],
): Promise<string[]> {
  const parent = resolve(repositoryRoot, SCRATCH_PARENT);
  await mkdir(parent, { recursive: true });
  const scratch = await mkdtemp(resolve(parent, SCRATCH_PREFIX));
  await writeUndoRecord(scratch, files);
  const newer: string[] = [];
  for (const [index, file] of files.entries())
    if (!(await undoWrite(repositoryRoot, scratch, index, file))) newer.push(file.path);
  // A failure above leaves the folder, because it may hold the only copy of a save.
  await rm(scratch, { recursive: true, force: true });
  await pruneEmptyParents(repositoryRoot, dirname(scratch));
  return newer;
}

/** A person's save that an undo had taken out of its place when it was cut off. */
export interface CutOffUndoSave {
  /** The file it was saved to, relative to the repository root, or null when no record says it. */
  path: string | null;
  /** Where it is now, relative to the repository root: the file, or a folder Lervo cannot read. */
  heldAt: string;
}

/** What each taken-out file was, or null when the record cannot be read, whatever the reason. */
async function readUndoRecord(
  scratch: string,
): Promise<{ path: string; written: string | null }[] | null> {
  const text = await readFile(resolve(scratch, RECORD_NAME), "utf8").catch(() => null);
  if (text === null) return null;
  try {
    const record = JSON.parse(text) as { schemaVersion?: unknown; writes?: unknown } | null;
    if (record?.schemaVersion !== 1 || !Array.isArray(record.writes)) return null;
    const writes = record.writes as ({ path?: unknown; written?: unknown } | null)[];
    const readable = writes.every(
      (write) =>
        typeof write?.path === "string" &&
        (write.written === null || typeof write.written === "string"),
    );
    return readable ? (writes as { path: string; written: string | null }[]) : null;
  } catch (error) {
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/** The names in a folder: none when it is gone, null when it cannot be read. */
async function namesIn(folder: string): Promise<string[] | null> {
  try {
    return (await readdir(folder)).sort();
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? [] : null;
  }
}

/** What a path holds, or "unreadable" when that cannot be told, as when a folder stands there. */
async function readIdentity(path: string): Promise<string | null | "unreadable"> {
  try {
    return identity(await readPathContent(path));
  } catch {
    return "unreadable";
  }
}

/** Says no only when the disk shows it: the file is gone, Lervo wrote it, or its place holds it. */
async function mayBeSave(
  root: string,
  held: string,
  planned: { path: string; written: string | null },
): Promise<boolean> {
  const content = await readIdentity(held);
  if (content === "unreadable") return true;
  if (content === null || content === planned.written) return false;
  return content !== (await readIdentity(resolve(root, planned.path)));
}

/**
 * The saves that cut-off undos still hold. A taken-out file is one when it is not what the effect
 * wrote and its place does not hold the same content. What cannot be read counts, and is named
 * without hiding the others: naming a file that is no save is better than hiding a save. So this
 * does not fail on what it finds, and a caller can add it to an answer it already has. It changes
 * nothing.
 */
export async function listCutOffUndoSaves(repositoryRoot: string): Promise<CutOffUndoSave[]> {
  const parent = resolve(repositoryRoot, SCRATCH_PARENT);
  const unread = (path: string) => ({ path: null, heldAt: relative(repositoryRoot, path) });
  const names = await namesIn(parent);
  if (names === null) return [unread(parent)];
  const saves: CutOffUndoSave[] = [];
  for (const name of names.filter((item) => item.startsWith(SCRATCH_PREFIX))) {
    const scratch = resolve(parent, name);
    // Read before the names: an undo that ends meanwhile then shows no file without its record.
    const record = await readUndoRecord(scratch);
    const files = await namesIn(scratch);
    if (files === null) {
      saves.push(unread(scratch));
      continue;
    }
    for (const file of files) {
      const index = TAKEN_OUT.exec(file)?.[1];
      if (index === undefined) continue;
      const held = resolve(scratch, file);
      const planned = record?.[Number(index)];
      if (planned === undefined) saves.push(unread(held));
      else if (await mayBeSave(repositoryRoot, held, planned))
        saves.push({ path: planned.path, heldAt: relative(repositoryRoot, held) });
    }
  }
  return saves;
}

/** One sentence per save that a cut-off undo holds, or nothing when there are none. */
export function cutOffUndoSavesText(saves: readonly CutOffUndoSave[]): string {
  return saves
    .map(({ path, heldAt }) =>
      path === null
        ? ` ${heldAt} may be or hold a save made while Lervo was writing; Lervo could not read which file it belongs to.`
        : ` A save of ${path} made while Lervo was writing is at ${heldAt}. Take what you need from it, then delete it.`,
    )
    .join("");
}

/** One sentence for the paths `undoPlannedWrites` left alone, or nothing when there are none. */
export function newerSavesSentence(paths: readonly string[]): string {
  return paths.length === 0
    ? ""
    : ` ${paths.length} path(s) hold a save made meanwhile, so Lervo left them as they are: ${paths.join(", ")}.`;
}

/** Adds that sentence to an effect's own error, which keeps its class and code. */
export function withNewerSaves(error: unknown, paths: readonly string[]): unknown {
  if (error instanceof Error) error.message += newerSavesSentence(paths);
  return error;
}

function unreadPathsSentence(paths: readonly string[]): string {
  return paths.length === 0
    ? ""
    : ` Lervo could not read ${paths.length} path(s), so it does not know whether they hold a save made meanwhile: ${paths.join(", ")}.`;
}

/**
 * After a write took itself back: adds to its error the paths that hold something else than their
 * original (its hash, or null for no file), which someone saved there meanwhile, and apart from
 * them the paths that could not be read. An empty path is not named: there is nothing to look at.
 */
export async function withSavesFound(
  error: unknown,
  repositoryRoot: string,
  originals: ReadonlyMap<string, string | null>,
): Promise<unknown> {
  const newer: string[] = [];
  const unread: string[] = [];
  for (const [path, original] of originals)
    try {
      const held = await fileHash(resolve(repositoryRoot, path));
      if (held !== null && held !== original) newer.push(path);
    } catch {
      unread.push(path);
    }
  withNewerSaves(error, newer);
  if (error instanceof Error) error.message += unreadPathsSentence(unread);
  return error;
}
