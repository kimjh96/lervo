import { mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";

import { fileHash, isSameFile, moveAside, placeIfFree } from "./file-placement.js";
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

  const isUnchanged = async (item: TakenFile) => (await fileHash(item.file)) === item.hash;

  function forget(item: TakenFile): void {
    const index = taken.indexOf(item);
    if (index !== -1) taken.splice(index, 1);
  }

  /**
   * Takes the target out when it holds the expected bytes. Answers null when it does not. The file
   * counts as taken before the move, so that undo finds it when nobody could check the move.
   */
  async function take(path: string, target: string, hash: string): Promise<TakenFile | null> {
    if ((await fileHash(target)) !== hash) return null;
    await mkdir(asideFolder, { recursive: true });
    const item = { path, target, file: resolve(asideFolder, String(count)), hash };
    count += 1;
    taken.push(item);
    if (!(await moveAside(target, item.file))) {
      forget(item);
      return null;
    }
    placed.delete(target);
    return item;
  }

  /**
   * The bytes Lervo put at the target of a swap, also when placing them failed without an answer.
   * The staged file tells: a link leaves it as the same file, and a move leaves none. While it is
   * still a file of its own, the planned bytes at the target are another process's.
   */
  async function placedHash({ target, next }: FileSwap): Promise<string | undefined> {
    const known = placed.get(target);
    if (known !== undefined || next === null) return known;
    const moved = (await fileHash(next.staged)) === null;
    return moved || (await isSameFile(next.staged, target)) ? next.hash : undefined;
  }

  async function putBack(item: TakenFile): Promise<boolean> {
    if (!(await placeIfFree(item.file, item.target))) return false;
    forget(item);
    return true;
  }

  return {
    /** Puts one planned file in place. Throws `knowledge_plan_stale` when a save came first. */
    async swap(input: FileSwap): Promise<void> {
      // Recorded before the first step, so that undo puts the original back.
      swapped.push(input);
      if (input.expectedHash !== null) {
        const original = await take(input.path, input.target, input.expectedHash);
        if (original === null) throw changed(input.path);
        if (!(await isUnchanged(original))) throw changed(input.path);
      }
      if (input.next === null) return;
      if (!(await placeIfFree(input.next.staged, input.target))) throw changed(input.path);
      placed.set(input.target, input.next.hash);
    },

    /** Looks at every replaced file once more, before the write is recorded. */
    async assertTakenUnchanged(): Promise<void> {
      for (const item of taken) if (!(await isUnchanged(item))) throw changed(item.path);
    },

    /** Takes back what was written and restores what was replaced, except where a save is newer. */
    async undo(): Promise<void> {
      // A move that failed took nothing, and its file still stands in its place.
      for (const item of [...taken]) if ((await fileHash(item.file)) === null) forget(item);
      for (const swap of swapped.splice(0).reverse()) {
        const { path, target, expectedHash } = swap;
        const original = taken.find((item) => item.target === target);
        const ours = await placedHash(swap);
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
