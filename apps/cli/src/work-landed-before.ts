// Whether an approved commit had landed, as it was approved, before a result was built on it
// (pli_66fd2b3d). One work brought two commits: 7fecd63d91 landed on 2026-12-28 by ce109e5433, and
// f5988c5036, made on a main that held it, landed on 2026-12-30. Each had its own reviewer, and the
// first one's approval kept the result from closing. A fix that landed in the same merge as the
// approved commit is not such a case, whichever of the two the result names: nobody approved it.
import type { RefAnswersAt } from "./work-default-branch-answers.js";
import { askDefaultBranch, COMMIT_ID, within } from "./work-default-branch.js";
import { isGitsOwnMerge } from "./work-own-merge.js";
import { runGit } from "./workspace-base-git.js";

/** The most merges between an approved commit and the default branch that are looked at. */
const MAXIMUM_LANDING_MERGES = 32;

/** What Git answers when it could not say; it counts as nothing landed. */
type Unread = "unread";

/**
 * The first parent of the oldest commit on `tip`'s own line, its first parents, that `without` does
 * not have in its history: where that line enters it. Null when the whole line up to `tip` is in it,
 * or no parent is left. It walks only the line's commits since then.
 */
async function lineEntry(
  root: string,
  tip: string,
  without: string,
): Promise<{ readonly parent: string | null } | null | Unread> {
  const lines = await runGit(root, [
    "rev-list",
    "--first-parent",
    "--parents",
    tip,
    `^${without}`,
  ]).catch(() => null);
  if (lines === null) return "unread";
  const oldest = lines.trim().split("\n").at(-1)!;
  return oldest === "" ? null : { parent: oldest.split(" ")[1] ?? null };
}

/** The commit `tip` names, which is a ref's name where no kept answers read the tips. */
const namedBy = (root: string, tip: string): Promise<string | Unread> =>
  runGit(root, ["rev-parse", "--verify", `${tip}^{commit}`]).then(
    (commit) => commit.trim(),
    () => "unread",
  );

/** The first parent of the commit; null when it has none. */
async function firstParent(root: string, commit: string): Promise<string | null | Unread> {
  const line = await runGit(root, ["rev-list", "--parents", "-n", "1", commit]).catch(() => null);
  return line === null ? "unread" : (line.trim().split(" ")[1] ?? null);
}

/**
 * The newest commit of the default branch's own line that the result was built on: in the result's
 * history, and not the result itself, which that line has when the result is the merge that landed.
 */
async function builtOn(root: string, result: string, tip: string): Promise<string | null | Unread> {
  const entry = await lineEntry(root, tip, result);
  if (entry === "unread") return entry;
  const base = entry === null ? await namedBy(root, tip) : entry.parent;
  return base === result ? firstParent(root, result) : base;
}

/** The commits after `approved` in the history of `base`, each with its parents, parents first. */
async function commitsAfter(
  root: string,
  approved: string,
  base: string,
): Promise<ReadonlyMap<string, readonly string[]> | null> {
  const lines = await runGit(root, [
    "rev-list",
    "--ancestry-path",
    "--topo-order",
    "--reverse",
    "--parents",
    base,
    `^${approved}`,
  ]).catch(() => null);
  if (lines === null) return null;
  const rows = lines.split("\n").filter((line) => line !== "");
  return new Map(rows.map((line) => line.split(" ")).map(([commit, ...rest]) => [commit!, rest]));
}

/** What brought the approved commit to the default branch: the merges, parents first. */
interface Landing {
  /** The commit of the branch's line that the landing merge was made on. */
  readonly target: string;
  readonly merges: readonly (readonly [commit: string, first: string, other: string])[];
}

/**
 * The landing of the approved commit: every commit after it up to the oldest one on the branch's own
 * line that has it. Null when one of them is not a merge of two, or when there are too many.
 */
function landingOf(
  after: ReadonlyMap<string, readonly string[]>,
  approved: string,
  base: string,
): Landing | null {
  if (!after.has(base)) return null;
  let landing = base;
  for (let first = base; after.has(first); first = after.get(first)![0]!) landing = first;
  const target = after.get(landing)![0]!;
  const brought = new Set([landing]);
  const merges: [string, string, string][] = [];
  for (const [commit, parents] of [...after].reverse()) {
    if (!brought.has(commit)) continue;
    const [first, other, ...more] = parents;
    if (other === undefined || more.length > 0) return null;
    merges.push([commit, first!, other]);
    if (merges.length > MAXIMUM_LANDING_MERGES) return null;
    for (const parent of parents) brought.add(parent);
  }
  return { target, merges: merges.reverse() };
}

/**
 * Whether the landing brought the approved commit as it was approved. Each merge in it must be Git's
 * own, and one that the approved commit's branch made may only take in what the default branch held.
 * An approved commit on the default branch's own line fails this, since the next merge there takes in
 * something new: no merge says what landed together with it.
 * A merge that took that branch in may bring other branches beside it, as a landing of several pull
 * requests does. Null when Git could not say.
 */
async function broughtUnchanged(
  root: string,
  approved: string,
  { target, merges }: Landing,
): Promise<boolean | null> {
  const branch = new Set([approved]);
  for (const [commit, first, other] of merges) {
    if (!branch.has(first)) continue;
    const held = await within(root, other, target);
    if (held !== true) return held;
    branch.add(commit);
  }
  for (const [commit] of merges) {
    const own = await isGitsOwnMerge(root, commit);
    if (own !== true) return own;
  }
  return true;
}

/** The answer for one tip of the default branch; null when Git could not say. */
async function landedBeforeAt(
  root: string,
  approved: string,
  result: string,
  tip: string,
): Promise<boolean | null> {
  const base = await builtOn(root, result, tip);
  if (base === "unread") return null;
  if (base === null) return false;
  const after = await commitsAfter(root, approved, base);
  if (after === null) return null;
  const landing = landingOf(after, approved, base);
  return landing === null ? false : broughtUnchanged(root, approved, landing);
}

/**
 * Whether the default branch had `approved`, as it was approved, before `result` was built on it.
 * False when both came by one merge, when a commit or a conflict resolved by hand came with it, when
 * it is on the branch's own line, or when the result was built on an older main; null when Git gave
 * no answer. An answer is kept, as the branch's others are, while the ref's tip stays.
 */
export async function landedBeforeResult(
  root: string,
  approved: string,
  result: string,
  at: RefAnswersAt | null,
): Promise<boolean | null> {
  if (!COMMIT_ID.test(approved) || !COMMIT_ID.test(result)) return null;
  return askDefaultBranch(`${approved} before ${result}`, at, (tip) =>
    landedBeforeAt(root, approved, result, tip),
  );
}
