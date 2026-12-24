import { link, lstat, mkdir, readFile, rename, rm, unlink } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import { sha256 } from "./integrity.js";
import { RepositoryKnowledgeError } from "./types.js";

/** One file to write, replace, or delete. A null hash means that no file is there. */
export interface FileSwap {
  path: string;
  target: string;
  expectedHash: string | null;
  next: { staged: string; hash: string } | null;
}

/** A file taken out of the repository, and the only bytes it may be deleted with. */
interface TakenFile {
  path: string;
  target: string;
  file: string;
  hash: string;
}

function isCode(error: unknown, ...codes: string[]): boolean {
  return codes.includes((error as NodeJS.ErrnoException).code ?? "");
}

/** The hash of a regular file, null when nothing is there, and "other" for a link or a folder. */
async function hashOf(path: string): Promise<string | null> {
  try {
    if (!(await lstat(path)).isFile()) return "other";
    return sha256(await readFile(path));
  } catch (error) {
    if (isCode(error, "ENOENT")) return null;
    throw error;
  }
}

/** Moves a file to a free place. Answers false, and moves nothing, when the place is taken. */
async function placeIfFree(from: string, to: string): Promise<boolean> {
  await mkdir(dirname(to), { recursive: true });
  if ((await lstat(from)).isFile()) {
    try {
      // A hard link never replaces a file, so a save that arrived first stays.
      await link(from, to);
      await unlink(from);
      return true;
    } catch (error) {
      if (isCode(error, "EEXIST")) return false;
      if (!isCode(error, "EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EMLINK")) throw error;
    }
  }
  // A link, a folder, or a disk without hard links: look first, then move.
  if ((await hashOf(to)) !== null) return false;
  await rename(from, to);
  return true;
}

function changed(path: string): RepositoryKnowledgeError {
  return new RepositoryKnowledgeError(
    "knowledge_plan_stale",
    `${path} changed while Lervo was writing it.`,
  );
}

/**
 * Replaces files so that it can undo them, and deletes only bytes it planned to replace or wrote
 * itself. Anything else is a save someone made meanwhile, and it goes back to its place.
 */
export function createGuardedFileSwap(asideFolder: string) {
  const swapped: FileSwap[] = [];
  const taken: TakenFile[] = [];
  /** The bytes Lervo itself last put at a target. Only these may be taken out again. */
  const placed = new Map<string, string>();
  let count = 0;

  const isUnchanged = async (item: TakenFile) => (await hashOf(item.file)) === item.hash;

  /** Takes the target out when it holds the expected bytes. Answers null when it does not. */
  async function take(path: string, target: string, hash: string): Promise<TakenFile | null> {
    if ((await hashOf(target)) !== hash) return null;
    await mkdir(asideFolder, { recursive: true });
    const item = { path, target, file: resolve(asideFolder, String(count)), hash };
    count += 1;
    try {
      await rename(target, item.file);
    } catch (error) {
      if (isCode(error, "ENOENT")) return null;
      throw error;
    }
    taken.push(item);
    placed.delete(target);
    return item;
  }

  async function putBack(item: TakenFile): Promise<boolean> {
    if (!(await placeIfFree(item.file, item.target))) return false;
    const index = taken.indexOf(item);
    if (index !== -1) taken.splice(index, 1);
    return true;
  }

  return {
    /** Puts one planned file in place. Throws `knowledge_plan_stale` when a save came first. */
    async swap(input: FileSwap): Promise<void> {
      if (input.expectedHash !== null) {
        const original = await take(input.path, input.target, input.expectedHash);
        if (original === null) throw changed(input.path);
        // Recorded before the next step, so that undo puts the original back.
        swapped.push(input);
        if (!(await isUnchanged(original))) throw changed(input.path);
      }
      if (input.next === null) return;
      if (!(await placeIfFree(input.next.staged, input.target))) throw changed(input.path);
      placed.set(input.target, input.next.hash);
      if (input.expectedHash === null) swapped.push(input);
    },

    /** Looks at every replaced file once more, before the write is recorded. */
    async assertTakenUnchanged(): Promise<void> {
      for (const item of taken) if (!(await isUnchanged(item))) throw changed(item.path);
    },

    /** Takes back what was written and restores what was replaced, except where a save is newer. */
    async undo(): Promise<void> {
      for (const { path, target, expectedHash } of swapped.splice(0).reverse()) {
        const original = taken.find((item) => item.target === target);
        const ours = placed.get(target);
        if (ours !== undefined) {
          const written = await take(path, target, ours);
          // A save that arrived between the look and the move goes back before the original.
          if (written !== null && !(await isUnchanged(written))) await putBack(written);
        }
        if (original === undefined || expectedHash === null) continue;
        if (await putBack(original)) placed.set(target, expectedHash);
      }
    },

    /**
     * Deletes the files taken out. A save that reached one of them goes back to its place first.
     * Answers where such a save is kept when its place holds another save.
     */
    async discardTaken(): Promise<{ path: string; keptAt: string }[]> {
      const kept: { path: string; keptAt: string }[] = [];
      for (let item = taken.shift(); item !== undefined; item = taken.shift()) {
        if (await isUnchanged(item)) {
          await rm(item.file, { force: true });
          continue;
        }
        const ours = placed.get(item.target);
        if (ours !== undefined) await take(item.path, item.target, ours);
        if (!(await putBack(item))) kept.push({ path: item.path, keptAt: item.file });
      }
      return kept;
    },
  };
}
