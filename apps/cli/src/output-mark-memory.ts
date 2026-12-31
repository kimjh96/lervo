// Which directories a repository's tools marked, remembered for the worktrees where the same tool
// left no mark (ADR-0926). A tool tags its output directory only when it makes it: where another
// tool made the directory first, the same output stands there untagged. A tag says who made the
// directory, not who made each entry: a name someone put by hand stands in one tagged directory,
// what the tool makes stands in those of several worktrees. Only such names count.
import { readdir, readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";

import { replaceFile } from "@lervo/filesystem-durability";

import { holdsNoRepository } from "./conversation-worktree-marks.js";
import { runGit } from "./workspace-base-git.js";

/** In the Git directory all worktrees of the repository share, so it goes with the repository. */
const MEMORY_FILE = "lervo-output-marks.json";
/** Marked paths remembered per repository; past this, the one learned longest ago is forgotten. */
const MAXIMUM_PATHS = 256;
/** Entries remembered of one path; more are names made per run, which say nothing elsewhere. */
const MAXIMUM_ENTRIES = 256;
/** Worktrees whose tagged directory must have held an entry before it counts as output. */
const WITNESSES = 2;

/** The entries right inside a tagged directory, each with the worktrees it was seen in. */
type Entries = ReadonlyMap<string, readonly string[]>;
/** For each path a tag was found at, its entries. */
type Remembered = Map<string, Entries>;

export interface OutputMarkMemory {
  /** Remembers what stands in a tagged directory; `path` is relative to the worktree. */
  learn(path: string): Promise<void>;
  /**
   * Whether an untagged directory holds only what tagged directories at the same path held in
   * several worktrees. One other entry may be the only copy, so the whole directory stays then.
   */
  covers(path: string): Promise<boolean>;
  /** The same by the names alone, for a caller that looks for a repository inside by itself. */
  knows(path: string): Promise<boolean>;
  /** The remembered paths that stand here and are covered, none inside another. */
  covered(): Promise<readonly string[]>;
  /** Writes what was learned, when it changed. */
  keep(): Promise<void>;
}

const isNames = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((name) => typeof name === "string");
/** A name with what is remembered of it, as the file holds paths and entries. */
const isNamed = <T>(value: unknown, holds: (held: unknown) => held is T): value is [string, T] =>
  Array.isArray(value) && typeof value[0] === "string" && holds(value[1]);
const isEntries = (value: unknown): value is [string, string[]][] =>
  Array.isArray(value) && value.every((entry) => isNamed(entry, isNames));

/** A memory that is missing or does not read is empty: less is known to be output, never more. */
async function remembered(file: string): Promise<Remembered> {
  try {
    const value = JSON.parse(await readFile(file, "utf8")) as unknown;
    if (!Array.isArray(value)) return new Map();
    return new Map(
      value
        .filter((entry) => isNamed(entry, isEntries))
        .map(([path, entries]) => [path, new Map(entries)]),
    );
  } catch {
    return new Map();
  }
}

const isAbsent = (error: unknown) =>
  ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");

/**
 * The memory of the repository `worktree` belongs to. It judges the directories under `base`: the
 * worktree itself, or where the files of a closed one were carried, at the same paths.
 */
export async function outputMarkMemory(
  worktree: string,
  base: string = worktree,
): Promise<OutputMarkMemory> {
  const directories = await runGit(worktree, [
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
    "--git-dir",
  ]);
  const [shared = "", own = ""] = directories.split("\n");
  const file = resolve(shared, MEMORY_FILE);
  // Git's own name for the worktree, one per worktree of the repository.
  const witness = basename(own);
  const known = await remembered(file);
  let changed = false;
  const knows = async (path: string) => {
    const entries = known.get(path);
    if (entries === undefined) return false;
    const found = await readdir(resolve(base, path));
    return found.length > 0 && found.every((name) => (entries.get(name)?.length ?? 0) >= WITNESSES);
  };
  const covers = async (path: string) =>
    (await knows(path)) && (await holdsNoRepository(resolve(base, path)));
  return {
    async learn(path) {
      const found = await readdir(resolve(base, path));
      const entries = new Map(known.get(path));
      const news = found.filter((name) => {
        const seen = entries.get(name) ?? [];
        return seen.length < WITNESSES && !seen.includes(witness);
      });
      for (const name of news) entries.set(name, [...(entries.get(name) ?? []), witness]);
      if (news.length === 0 || entries.size > MAXIMUM_ENTRIES) return;
      known.delete(path);
      known.set(path, entries);
      for (const oldest of [...known.keys()].slice(0, -MAXIMUM_PATHS)) known.delete(oldest);
      changed = true;
    },
    covers,
    knows,
    async covered() {
      const paths: string[] = [];
      for (const path of [...known.keys()].sort()) {
        if (paths.some((outer) => path.startsWith(outer))) continue;
        const stands = await covers(path).catch((error: unknown) => {
          if (isAbsent(error)) return false;
          throw error;
        });
        if (stands) paths.push(path);
      }
      return paths;
    },
    async keep() {
      if (changed)
        await replaceFile(
          file,
          `${JSON.stringify([...known].map(([path, entries]) => [path, [...entries]]))}\n`,
        );
      changed = false;
    },
  };
}
