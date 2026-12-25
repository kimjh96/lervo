import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { moveAside, placeIfFree } from "./file-placement.js";
import { sha256 } from "./integrity.js";
import { keepSave } from "./kept-saves.js";
import { pruneEmptyParents } from "./safe-parent-directories.js";

const SCRATCH_PARENT = ".lervo/state/knowledge";

/**
 * What an effect leaves at each path it changes: the identity of the content (`sha256:` of a
 * file's bytes, or `linkIdentity`), or null for a path it removes. An effect names this before it
 * writes, because afterwards the disk cannot tell Lervo's bytes from a person's.
 */
export type PlannedWrites = ReadonlyMap<string, string | null>;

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
    const aside = resolve(scratch, `written-${index}`);
    // A save that arrived between the look and the move goes back.
    if ((await moveAside(target, aside)) && identity(await readPathContent(aside)) !== written) {
      if (!(await placeIfFree(aside, target))) await keepSave(root, aside, path);
      return false;
    }
  }
  return before === null || placeIfFree(copy, target);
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
  const scratch = await mkdtemp(resolve(parent, "undo-"));
  const newer: string[] = [];
  for (const [index, file] of files.entries())
    if (!(await undoWrite(repositoryRoot, scratch, index, file))) newer.push(file.path);
  // A failure above leaves the folder, because it may hold the only copy of a save.
  await rm(scratch, { recursive: true, force: true });
  await pruneEmptyParents(repositoryRoot, dirname(scratch));
  return newer;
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
