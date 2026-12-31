// How Git reads the merges behind a landed commit: a commit's parents, whether a merge is Git's own
// merge of them, and what a head carries unchanged through the merges of the target branch.
import { within } from "./work-default-branch.js";
import { runGit } from "./workspace-base-git.js";

/** The most merges of the target branch followed back from a landed head. */
export const MAXIMUM_MERGES = 32;
/** How long Git may take to merge one commit again before the merge counts as unreadable. */
const REMERGE_TIMEOUT_MS = 20_000;

/** Why a merge was not counted as carrying the commit before it. */
export type LandedMissCode =
  /** Its result differs from Git's own merge: a conflict resolved by hand, or a change added. */
  | "merge_resolved_by_hand"
  /** It merged in commits the target branch did not already hold. */
  | "merge_brings_other_work"
  /** It has more than two parents, which `--remerge-diff` cannot merge again. */
  | "merge_octopus"
  /** Git could not read or merge it again: an older Git, a missing object, or a timeout. */
  | "merge_unreadable"
  /** More merges lie behind the landed head than one look follows. */
  | "merge_chain_too_long";

export interface LandedMiss {
  readonly merge: string;
  readonly code: LandedMissCode;
}

/** Whether every Git call a judgment made answered; a call that did not sets `all` to false. */
export interface CallsAnswered {
  all: boolean;
}

/**
 * `value`, marking the judgment unanswered when it is null. A judgment that met a call Git did not
 * answer still says what it found, as strictly as before, but it is not kept: the next look asks
 * again.
 */
export function answered<Value>(value: Value | null, judged: CallsAnswered): Value | null {
  if (value === null) judged.all = false;
  return value;
}

export async function parentsOf(root: string, commit: string): Promise<string[] | null> {
  const line = await runGit(root, ["rev-list", "--parents", "-n", "1", commit]).catch(() => null);
  const [named, ...parents] = line?.trim().split(/\s+/u) ?? [];
  return named === commit ? parents : null;
}

/**
 * Why a two-parent merge is not Git's own merge of its parents; null when it is. `--remerge-diff`
 * (Git 2.36) merges the parents again and lists each file whose result differs.
 */
export async function remergeMiss(
  root: string,
  merge: string,
  judged: CallsAnswered,
): Promise<LandedMissCode | null> {
  const changed = answered(
    await runGit(
      root,
      ["show", "--remerge-diff", "--format=", "--name-only", "--no-color", "--no-ext-diff", merge],
      { timeout: REMERGE_TIMEOUT_MS },
    ).catch(() => null),
    judged,
  );
  if (changed === null) return "merge_unreadable";
  return changed.trim() === "" ? null : "merge_resolved_by_hand";
}

/** What a head carries unchanged, itself first, and the merge that stopped the walk behind it. */
export interface Carried {
  readonly commits: readonly string[];
  readonly misses: readonly LandedMiss[];
}

/**
 * What a head carries. Behind it, each merge that only took in what the target already held, as
 * Git's own merge, carries its first parent unchanged, so an approval of that parent still holds.
 * The walk stops at the first commit of the branch's own, or at the first merge it cannot count,
 * which it names.
 */
export async function carriedBy(
  root: string,
  head: string,
  target: string,
  judged: CallsAnswered,
): Promise<Carried> {
  const commits = [head];
  const stoppedAt = (merge: string, code: LandedMissCode) => ({
    commits,
    misses: [{ merge, code }],
  });
  for (let tip = head; ;) {
    if (commits.length > MAXIMUM_MERGES) return stoppedAt(tip, "merge_chain_too_long");
    const before = answered(await parentsOf(root, tip), judged);
    if (before === null) return stoppedAt(tip, "merge_unreadable");
    if (before.length < 2) return { commits, misses: [] };
    const [first, ...others] = before as [string, ...string[]];
    if (others.length > 1) return stoppedAt(tip, "merge_octopus");
    const held = answered(await within(root, others[0]!, target), judged);
    if (held === null) return stoppedAt(tip, "merge_unreadable");
    if (!held) return stoppedAt(tip, "merge_brings_other_work");
    const code = await remergeMiss(root, tip, judged);
    if (code !== null) return stoppedAt(tip, code);
    commits.push(first);
    tip = first;
  }
}
