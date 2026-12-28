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
): Promise<ReadonlySet<string> | null> {
  const diff = await git(root, ["diff", "--name-only", "--no-renames", "-z", from, to]);
  return diff.ok ? new Set(diff.out.split("\0").filter((path) => path !== "")) : null;
}

/** The commit `tip`'s branch stood at, at a moment since `since`; null before its first commit. */
export async function tipsSince(
  root: string,
  tip: string,
  since: string,
): Promise<(at: string) => string | null> {
  const log = await git(root, [
    "log",
    "--first-parent",
    "--format=%H %cI %P",
    `--since=${since}`,
    tip,
  ]);
  if (!log.ok) throw new Error("agent_memory_ground_log_unread");
  const landed = log.out
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => {
      const [commit, at, parent] = line.split(" ");
      // The first commit names none, and Git reads a nameless one as the index.
      return { commit: commit!, at: Date.parse(at!), parent: parent === "" ? null : parent! };
    });
  const last = landed.at(-1);
  const before = last === undefined ? tip : last.parent;
  return (at) => landed.find((commit) => commit.at <= Date.parse(at))?.commit ?? before;
}
