// Which directories a repository's tools marked, remembered for the worktrees where the same tool
// left no mark (ADR-0925). A tool tags its output directory only when it makes it: where another
// tool made the directory first, the same output stands there untagged. What a tag covered at the
// same path in another worktree of the repository says so; a name alone never does.
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { replaceFile } from "@lervo/filesystem-durability";

import { holdsNoRepository } from "./conversation-worktree-marks.js";
import { runGit } from "./workspace-base-git.js";

/** In the Git directory all worktrees of the repository share, so it goes with the repository. */
const MEMORY_FILE = "lervo-output-marks.json";
/** Marked paths remembered per repository; past this, the one learned longest ago is forgotten. */
const MAXIMUM_PATHS = 256;
/** Entries remembered of one path; more are names made per run, which say nothing elsewhere. */
const MAXIMUM_ENTRIES = 256;

/** For each path a tag was found at, the entries right inside it. */
type Remembered = Map<string, readonly string[]>;

export interface OutputMarkMemory {
  /** Remembers what stands in a tagged directory; `path` is relative to the worktree. */
  learn(path: string): Promise<void>;
  /**
   * Whether an untagged directory holds only what a tag covered at the same path. One entry no tag
   * covered may be the only copy, so the whole directory stays then.
   */
  covers(path: string): Promise<boolean>;
  /** Writes what was learned, when it changed. */
  keep(): Promise<void>;
}

const isNames = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((name) => typeof name === "string");

/** A memory that is missing or does not read is empty: less is known to be output, never more. */
async function remembered(file: string): Promise<Remembered> {
  try {
    const value = JSON.parse(await readFile(file, "utf8")) as unknown;
    if (!Array.isArray(value)) return new Map();
    return new Map(
      value.filter(
        (entry): entry is [string, string[]] =>
          Array.isArray(entry) && typeof entry[0] === "string" && isNames(entry[1]),
      ),
    );
  } catch {
    return new Map();
  }
}

/** The memory of the repository the worktree belongs to. */
export async function outputMarkMemory(worktree: string): Promise<OutputMarkMemory> {
  const shared = await runGit(worktree, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  const file = resolve(shared, MEMORY_FILE);
  const known = await remembered(file);
  let changed = false;
  return {
    async learn(path) {
      const found = await readdir(resolve(worktree, path));
      const before = known.get(path) ?? [];
      const names = [...new Set([...before, ...found])].sort();
      if (names.length === before.length || names.length > MAXIMUM_ENTRIES) return;
      known.delete(path);
      known.set(path, names);
      for (const oldest of [...known.keys()].slice(0, -MAXIMUM_PATHS)) known.delete(oldest);
      changed = true;
    },
    async covers(path) {
      const names = known.get(path);
      if (names === undefined) return false;
      const directory = resolve(worktree, path);
      const found = await readdir(directory);
      return (
        found.length > 0 &&
        found.every((name) => names.includes(name)) &&
        (await holdsNoRepository(directory))
      );
    },
    async keep() {
      if (changed) await replaceFile(file, `${JSON.stringify([...known])}\n`);
      changed = false;
    },
  };
}
