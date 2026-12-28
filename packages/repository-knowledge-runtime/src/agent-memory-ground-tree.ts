import { knowledgeGlobMatch } from "@lervo/repository-knowledge";

import { git } from "./agent-memory-git.js";
import { readGitObjects } from "./git-object-batch.js";

/** The files of one commit, as the judgment of an entry's ground reads them (ADR-1071). */
export interface GroundTree {
  tip: string;
  /** Blob of each file, by path. */
  blobs: ReadonlyMap<string, string>;
  /** The files `path` names: itself, those of a directory, or those a glob matches. */
  named(path: string): string[];
  /** The text of each of `paths` the tree holds. */
  read(paths: readonly string[]): Promise<Map<string, string>>;
}

const isGlob = (path: string) => /[*?[]/u.test(path);
const bare = (path: string) => path.replace(/\/+$/u, "");

/** When files changed, asked by a path as an entry's scope writes it: a file, a folder, or a glob. */
export interface ChangedFiles {
  /** The newest change of a file `path` names, or null when none changed. */
  lastUnder(path: string): number | null;
}

/** Indexes each file under itself and every folder above it, so only a glob looks at them all. */
export function changedFiles(changes: Iterable<readonly [string, number]>): ChangedFiles {
  const files = new Map(changes);
  const under = new Map<string, number>();
  for (const [file, at] of files)
    for (let end = file.length; end > 0; end = file.lastIndexOf("/", end - 1)) {
      const path = file.slice(0, end);
      under.set(path, Math.max(at, under.get(path) ?? at));
    }
  return {
    lastUnder(path) {
      if (!isGlob(path)) return under.get(bare(path)) ?? null;
      const matched = [...files].filter(([file]) => knowledgeGlobMatch(path, file) !== null);
      return matched.length === 0 ? null : Math.max(...matched.map(([, at]) => at));
    },
  };
}

export async function readGroundTree(root: string, tip: string): Promise<GroundTree> {
  const listed = await git(root, ["ls-tree", "-r", "-z", tip]);
  if (!listed.ok) throw new Error("agent_memory_ground_tree_unread");
  const blobs = new Map<string, string>();
  for (const line of listed.out.split("\0")) {
    const [meta, path] = line.split("\t");
    const [, type, blob] = (meta ?? "").split(" ");
    if (path !== undefined && blob !== undefined && type === "blob") blobs.set(path, blob);
  }
  return {
    tip,
    blobs,
    named(path) {
      if (blobs.has(bare(path))) return [bare(path)];
      const files = [...blobs.keys()];
      if (isGlob(path)) return files.filter((file) => knowledgeGlobMatch(path, file) !== null);
      return files.filter((file) => file.startsWith(`${bare(path)}/`));
    },
    async read(paths) {
      const held = paths.flatMap((path) => {
        const blob = blobs.get(path);
        return blob === undefined ? [] : [[path, blob] as const];
      });
      const texts = await readGitObjects(root, [...new Set(held.map(([, blob]) => blob))]);
      return new Map(
        held.flatMap(([path, blob]) => {
          const text = texts.get(blob);
          return text === undefined ? [] : [[path, text] as const];
        }),
      );
    },
  };
}

/** The files that differ between two commits, or null when Git no longer has the earlier one. */
export async function filesChangedBetween(
  root: string,
  from: string,
  to: string,
): Promise<ChangedFiles | null> {
  const diff = await git(root, ["diff", "--name-only", "--no-renames", "-z", from, to]);
  if (!diff.ok) return null;
  return changedFiles(
    diff.out
      .split("\0")
      .filter((path) => path !== "")
      .map((path) => [path, 0] as const),
  );
}

/** When each file last changed on `tip`, for the commits made since `since`. */
export async function filesChangedSince(
  root: string,
  tip: string,
  since: string,
): Promise<ChangedFiles> {
  const log = await git(root, [
    "log",
    "--no-renames",
    "--name-only",
    "--format=%x01%cI",
    "-z",
    `--since=${since}`,
    tip,
  ]);
  if (!log.ok) throw new Error("agent_memory_ground_log_unread");
  const changed = new Map<string, number>();
  for (const commit of log.out.split("\u0001")) {
    const [at, ...names] = commit.split("\0");
    const moment = Date.parse(at ?? "");
    for (const path of names.map((name) => name.replace(/^\n/u, "")))
      if (path !== "" && moment > (changed.get(path) ?? 0)) changed.set(path, moment);
  }
  return changedFiles(changed);
}
