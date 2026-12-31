import { posix } from "node:path";
import { promisify } from "node:util";

import { execFile } from "@lervo/bounded-process";
import { repositorySnapshotGitHead } from "@lervo/orchestrator";

const execute = promisify(execFile);
const MAXIMUM_BYTES = 256 * 1024;
interface TreeEntry {
  mode: string;
  hash: string;
}

/** The tree's skill files as Git lists them, NUL-separated. */
async function listed(root: string, commit: string): Promise<string> {
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(commit)) throw new Error("Invalid skill revision.");
  const { stdout } = await execute(
    "git",
    ["-C", root, "ls-tree", "-r", "-z", commit, "--", ".agents", ".claude/skills", ".codex/skills"],
    { timeout: 5000, maxBuffer: 2 * 1024 * 1024 },
  );
  return stdout;
}

/**
 * Bounded Git object reads. No working-tree file can supply historical skill evidence. Without
 * `revision` it reads HEAD; a checkout that has no commit yet holds no committed skill. A HEAD that
 * Git cannot read rejects.
 */
export async function terminalSkillRevisionFiles(
  root: string,
  revision?: string,
  /** The blobs read so far, by their object ID. A caller of several revisions shares them. */
  blobs: Map<string, Buffer> = new Map(),
) {
  const commit = revision ?? (await repositorySnapshotGitHead(root));
  const tree = new Map<string, TreeEntry>();
  const entries = (commit === undefined ? "" : await listed(root, commit))
    .split("\0")
    .filter(Boolean);
  if (entries.length > 8192) throw new Error("Skill tree exceeds its bound.");
  for (const line of entries) {
    const match = /^(\d+) blob ([a-f0-9]+)\t(.+)$/u.exec(line);
    if (match) tree.set(match[3]!, { mode: match[1]!, hash: match[2]! });
  }
  async function bytes(entry: TreeEntry): Promise<Buffer> {
    const cached = blobs.get(entry.hash);
    if (cached) return cached;
    const { stdout } = await execute("git", ["-C", root, "cat-file", "blob", entry.hash], {
      encoding: "buffer",
      timeout: 2000,
      maxBuffer: MAXIMUM_BYTES + 1,
    });
    if (stdout.length > MAXIMUM_BYTES) throw new Error("Skill blob exceeds its bound.");
    blobs.set(entry.hash, stdout);
    return stdout;
  }
  async function follow(path: string): Promise<string | null> {
    for (let depth = 0; depth < 16; depth++) {
      if (posix.isAbsolute(path) || path === ".." || path.startsWith("../")) return null;
      const parts = path.split("/");
      let changed = false;
      for (let index = 1; index <= parts.length; index++) {
        const prefix = parts.slice(0, index).join("/");
        const entry = tree.get(prefix);
        if (entry?.mode !== "120000") continue;
        const target = (await bytes(entry)).toString("utf8");
        if (posix.isAbsolute(target) || target.includes("\0")) return null;
        path = posix.normalize(posix.join(posix.dirname(prefix), target, ...parts.slice(index)));
        changed = true;
        break;
      }
      if (!changed) return path;
    }
    throw new Error("Skill link exceeds its traversal bound.");
  }
  function names(directory: string): string[] {
    const names = [
      ...new Set(
        [...tree.keys()]
          .filter((path) => path.startsWith(`${directory}/`))
          .map((path) => path.slice(directory.length + 1).split("/")[0]!),
      ),
    ].sort();
    if (names.length > 1024) throw new Error("Installed skill catalog exceeds its bound.");
    return names;
  }
  return {
    names,
    follow,
    async read(path: string) {
      const entry = tree.get(path);
      return entry && /^100(?:644|755)$/u.test(entry.mode) ? bytes(entry) : null;
    },
  };
}
