// ADR-1020: whether a line that is not on the tip of its branch was taken out there. A branch that no
// longer carries the commit lacks the line too, and so does a file that Git cannot read; neither says
// that anybody corrected it.
import { turnGit, unlessGitFails } from "./terminal-turn-git.js";
import { uncarriedCommits, type BranchTip } from "./written-carried-commits.js";

/** How many branches are asked about at once. */
const BRANCHES_AT_ONCE = 4;
/** A line `git ls-tree -z` writes for a path that a tree holds. */
const TREE_ENTRY = /^(\d+) [a-z]+ ([a-f0-9]+)\t(.*)$/su;
const DIRECTORY_MODE = "040000";
const FILE_MODES = new Set(["100644", "100755"]);

/** A file whose text on the tip of its branch does not show a line that `commit` wrote. */
export interface MissingLine extends BranchTip {
  readonly commit: string;
  readonly path: string;
  /** The object the text was read from; null when Git gave none. */
  readonly object: string | null;
}

interface TreeEntry {
  readonly mode: string;
  readonly object: string;
}

/** What stands at each of `paths` in `tip`. A tree Git cannot read throws; it is not an absence. */
async function entriesAt(
  root: string,
  tip: string,
  paths: readonly string[],
  deadlineAt: number,
): Promise<Map<string, TreeEntry>> {
  const output = await turnGit(
    root,
    ["--literal-pathspecs", "ls-tree", "-z", "--full-tree", tip, "--", ...new Set(paths)],
    deadlineAt,
  );
  const entries = new Map<string, TreeEntry>();
  for (const line of output.split("\0")) {
    const [, mode, object, path] = TREE_ENTRY.exec(line) ?? [];
    if (mode !== undefined && object !== undefined && path !== undefined)
      entries.set(path, { mode, object });
  }
  return entries;
}

/** Whether the text without the line is the file's: no file is left there, or its text was read. */
function readWhole(entry: TreeEntry | undefined, object: string | null): boolean {
  if (entry === undefined || entry.mode === DIRECTORY_MODE) return true;
  return FILE_MODES.has(entry.mode) && entry.object === object;
}

/** Those of one tip's `missing` lines that were taken out. Throws when Git does not say. */
async function takenOutAt<Line extends MissingLine>(
  root: string,
  missing: readonly [Line, ...Line[]],
  deadlineAt: number,
): Promise<Line[]> {
  const [first] = missing;
  const paths = missing.map(({ path }) => path);
  const entries = await entriesAt(root, first.tip, paths, deadlineAt);
  const read = missing.filter(({ path, object }) => readWhole(entries.get(path), object));
  if (read.length === 0) return [];
  const commits = [...new Set(read.map(({ commit }) => commit))];
  const lost = await uncarriedCommits(root, first, commits, deadlineAt);
  return read.filter(({ commit }) => !lost.has(commit));
}

/**
 * Those of `missing` whose line was taken out on its branch. The rest stay unknown: the branch was
 * moved off the commit, the file's place holds something else, or Git did not say by `deadlineAt`.
 */
export async function linesTakenOut<Line extends MissingLine>(
  root: string,
  missing: readonly Line[],
  deadlineAt: number,
): Promise<Set<Line>> {
  const tips = new Map<string, [Line, ...Line[]]>();
  for (const line of missing) {
    const key = `${line.ref} ${line.tip}`;
    const held = tips.get(key);
    if (held === undefined) tips.set(key, [line]);
    else held.push(line);
  }
  const waiting = [...tips.values()];
  const taken = new Set<Line>();
  const work = async () => {
    for (let next = waiting.pop(); next !== undefined; next = waiting.pop()) {
      const lines = await unlessGitFails(takenOutAt(root, next, deadlineAt));
      for (const line of lines ?? []) taken.add(line);
    }
  };
  await Promise.all(Array.from({ length: BRANCHES_AT_ONCE }, work));
  return taken;
}
