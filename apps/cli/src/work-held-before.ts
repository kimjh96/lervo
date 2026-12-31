// pli_a4486fed: whether the default branch held an approved commit before the merge a result names,
// and what that merge brought instead, as Git says. Whether what it brought is other work's is for
// the records' rules: `approvedAsOtherWork`.
import { within } from "./work-default-branch.js";
import {
  answered,
  type CallsAnswered,
  carriedBy,
  MAXIMUM_MERGES,
  parentsOf,
  remergeMiss,
} from "./work-merge-reading.js";
import { runGit } from "./workspace-base-git.js";

/** A head a merge brought: what it carries unchanged, and the heads joined in it, if it joins any. */
export interface BroughtHead {
  readonly carried: readonly string[];
  readonly joined: readonly BroughtHead[];
}

/** What a merge brought to a default branch that already held the approved commit. */
export interface HeldBefore {
  readonly brought: BroughtHead;
  /** What landed since the approved commit, up to the merge, that its approval does not cover. */
  readonly between: readonly string[];
}

/** The commits from an approved one up to a merge, each with its parents. */
async function parentsSince(
  root: string,
  approved: string,
  merge: string,
): Promise<Map<string, readonly string[]> | null> {
  const lines = await runGit(root, ["rev-list", "--parents", `${approved}..${merge}`]).catch(
    () => null,
  );
  if (lines === null) return null;
  return new Map(
    lines.split("\n").map((line) => {
      const [commit = "", ...parents] = line.split(" ");
      return [commit, parents];
    }),
  );
}

/** The commits of the default branch itself among these, following first parents from its merge. */
function mainline(since: ReadonlyMap<string, readonly string[]>, merge: string): Set<string> {
  const line = new Set<string>();
  for (let at: string | undefined = merge; at !== undefined && since.has(at);) {
    line.add(at);
    at = since.get(at)![0];
  }
  return line;
}

/**
 * The commits its approval covers when the approved commit landed by a merge of Git's own with
 * nothing of its branch on top: its branch's merges and the landing merge; null when it did not. A
 * branch that took the default branch on top of the approved commit, by Git's own merge, carries it
 * unchanged; one that went on with any other commit does not, and neither does an approved commit
 * the default branch took without a merge.
 */
async function landedAsApproved(
  root: string,
  approved: string,
  merge: string,
  since: ReadonlyMap<string, readonly string[]>,
  judged: CallsAnswered,
): Promise<ReadonlySet<string> | null> {
  const main = mainline(since, merge);
  const ownMerge = async (commit: string) =>
    (since.get(commit)?.length ?? 0) === 2 && (await remergeMiss(root, commit, judged)) === null;
  const covered = new Set<string>();
  let tip = approved;
  for (let merges = 0; merges < MAXIMUM_MERGES; merges += 1) {
    const next = [...since].filter(([, parents]) => parents[0] === tip);
    if (next.length === 0) {
      for (const [commit, parents] of since)
        if (parents.slice(1).includes(tip) && (await ownMerge(commit))) return covered.add(commit);
      return null;
    }
    const [[commit, parents]] = next as [[string, readonly string[]]];
    if (next.length > 1 || !main.has(parents[1] ?? "") || !(await ownMerge(commit))) return null;
    covered.add(commit);
    tip = commit;
  }
  return null;
}

/**
 * What a head brings to the target. A head that joins others by Git's own merges, as a landing of
 * several pull requests does, names each; `left` bounds how many heads are read, and none is left
 * out in silence: null when there are more, or Git gave no answer.
 */
async function broughtBy(
  root: string,
  head: string,
  target: string,
  judged: CallsAnswered,
  left: { heads: number },
): Promise<BroughtHead | null> {
  if (left.heads === 0) return null;
  left.heads -= 1;
  const { commits, misses } = await carriedBy(root, head, target, judged);
  const [stop] = misses;
  if (stop?.code !== "merge_brings_other_work") return { carried: commits, joined: [] };
  const parents = answered(await parentsOf(root, stop.merge), judged);
  if (parents === null) return null;
  if ((await remergeMiss(root, stop.merge, judged)) !== null)
    return { carried: commits, joined: [] };
  const joined: BroughtHead[] = [];
  for (const parent of parents) {
    const held = answered(await within(root, parent, target), judged);
    if (held === null) return null;
    if (held) continue;
    const brought = await broughtBy(root, parent, target, judged, left);
    if (brought === null) return null;
    joined.push(brought);
  }
  return { carried: commits, joined };
}

/**
 * What the merge brought, when the default branch already held the approved commit before it, as it
 * was approved; null when it did not, or Git could not tell. On 2026-12-31 a result named the later
 * merge dc9816332 of the default branch, which held the approved 1d87d01b8 since #3134, and its
 * reviewer was called to review what the merge brought, another agent's #3129.
 */
export async function heldBefore(
  root: string,
  merge: string,
  approved: string,
  judged: CallsAnswered,
): Promise<HeldBefore | null> {
  const parents = answered(await parentsOf(root, merge), judged);
  if (parents?.length !== 2) return null;
  const [target, head] = parents as [string, string];
  // The cheap question first: most results name the merge that brought their own work.
  if (answered(await within(root, approved, target), judged) !== true) return null;
  if ((await remergeMiss(root, merge, judged)) !== null) return null;
  const since = answered(await parentsSince(root, approved, merge), judged);
  if (since === null) return null;
  const covered = await landedAsApproved(root, approved, merge, since, judged);
  if (covered === null) return null;
  const brought = await broughtBy(root, head, target, judged, { heads: MAXIMUM_MERGES });
  if (brought === null) return null;
  // The merge itself is what the result names, so it says nothing of what landed before it.
  const between = [...since.keys()].filter((commit) => commit !== merge && !covered.has(commit));
  return { brought, between };
}

/** Whether everything the head brings is what `accepts` says of the commits that carry it. */
export function allBrought(
  { carried, joined }: BroughtHead,
  accepts: (commits: readonly string[]) => boolean,
): boolean {
  return accepts(carried) || (joined.length > 0 && joined.every((one) => allBrought(one, accepts)));
}
