// What a result's merge commit landed, as Git says (pli_a5c467f2, pli_9d2c82ed). The rules decide
// whether an approval counts; Git alone can say which commits a merge carries unchanged, so this
// port reads it and passes only the answer, with the reason for every merge it would not count.
import { reviewsOf, type WorkLanded, type WorkLedger } from "@lervo/repository-knowledge";

import type { DefaultBranchAnswers, RefAnswersAt } from "./work-default-branch-answers.js";
import { GitRunError, runGit } from "./workspace-base-git.js";

const COMMIT = /^[a-f0-9]{40,64}$/u;
/** The most merges of the target branch followed back from a landed head. */
const MAXIMUM_MERGES = 32;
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

export interface LandedReading {
  /** Of each merge commit among the results, the commits it lands unchanged. */
  readonly landed: WorkLanded;
  /** Of each result commit, the merges that stopped what it lands, with the reason. */
  readonly misses: ReadonlyMap<string, readonly LandedMiss[]>;
}

async function parentsOf(root: string, commit: string): Promise<string[] | null> {
  const line = await runGit(root, ["rev-list", "--parents", "-n", "1", commit]).catch(() => null);
  const [named, ...parents] = line?.trim().split(/\s+/u) ?? [];
  return named === commit ? parents : null;
}

/** Whether `older` is in the history of `newer`; null when Git could not tell. */
async function within(root: string, older: string, newer: string): Promise<boolean | null> {
  return runGit(root, ["merge-base", "--is-ancestor", older, newer]).then(
    () => true,
    (error: unknown) => (error instanceof GitRunError && error.code === 1 ? false : null),
  );
}

/**
 * Why a two-parent merge is not Git's own merge of its parents; null when it is. `--remerge-diff`
 * (Git 2.36) merges the parents again and lists each file whose result differs.
 */
async function remergeMiss(root: string, merge: string): Promise<LandedMissCode | null> {
  const changed = await runGit(
    root,
    ["show", "--remerge-diff", "--format=", "--name-only", "--no-color", "--no-ext-diff", merge],
    { timeout: REMERGE_TIMEOUT_MS },
  ).catch(() => null);
  if (changed === null) return "merge_unreadable";
  return changed.trim() === "" ? null : "merge_resolved_by_hand";
}

/**
 * What one result commit lands. A merge lands what it merged in when it is Git's own merge. Behind
 * that head, each merge that only took in what the target already held, as Git's own merge, carries
 * its first parent unchanged, so an approval of that parent still holds. The walk stops at the
 * first commit of the branch's own, or at the first merge it cannot count, which it names.
 */
async function landedOne(
  root: string,
  commit: string,
): Promise<{ merged: string[]; misses: LandedMiss[] }> {
  const parents = await parentsOf(root, commit);
  if (parents === null || parents.length < 2) return { merged: [], misses: [] };
  const miss = (merge: string, code: LandedMissCode) => [{ merge, code }];
  const [target, ...heads] = parents as [string, ...string[]];
  if (heads.length > 1) return { merged: [], misses: miss(commit, "merge_octopus") };
  const own = await remergeMiss(root, commit);
  if (own !== null) return { merged: [], misses: miss(commit, own) };
  const merged = [heads[0]!];
  for (let tip = heads[0]!; ;) {
    if (merged.length > MAXIMUM_MERGES)
      return { merged, misses: miss(tip, "merge_chain_too_long") };
    const before = await parentsOf(root, tip);
    if (before === null) return { merged, misses: miss(tip, "merge_unreadable") };
    if (before.length < 2) return { merged, misses: [] };
    const [first, ...others] = before as [string, ...string[]];
    if (others.length > 1) return { merged, misses: miss(tip, "merge_octopus") };
    const held = await within(root, others[0]!, target);
    if (held === null) return { merged, misses: miss(tip, "merge_unreadable") };
    if (!held) return { merged, misses: miss(tip, "merge_brings_other_work") };
    const code = await remergeMiss(root, tip);
    if (code !== null) return { merged, misses: miss(tip, code) };
    merged.push(first);
    tip = first;
  }
}

/**
 * The lines a change adds and removes, with its file headers, as `git diff` prints them without
 * context: the hunks' line numbers and the blobs' IDs are left out, since a rebase moves both, and
 * everything else stays, binary content and modes included. Null when Git cannot read the change.
 */
async function changedLines(root: string, from: string, to: string): Promise<string | null> {
  const diff = await runGit(root, [
    "diff",
    "--no-color",
    "--no-ext-diff",
    "--no-renames",
    "--binary",
    "-U0",
    from,
    to,
  ]).catch(() => null);
  if (diff === null) return null;
  return diff
    .split("\n")
    .filter((line) => !line.startsWith("@@") && !line.startsWith("index "))
    .join("\n");
}

/**
 * Of the approved commits, those whose own change, from where they left the target, has exactly
 * the lines the merge adds to its first parent: a rebased copy that lands that change unaltered
 * (pli_2bf49ea0). On 2026-12-05 #1178 landed rebased copies of its approved head, and the approval
 * needed a second review record. One line more, fewer, or different, and it does not count.
 */
async function rebasedCopies(
  root: string,
  merge: string,
  approved: readonly string[],
): Promise<string[]> {
  if (approved.length === 0) return [];
  const parents = await parentsOf(root, merge);
  if (parents === null || parents.length !== 2) return [];
  const target = parents[0]!;
  const landedChange = await changedLines(root, target, merge);
  if (landedChange === null || landedChange === "") return [];
  const copies: string[] = [];
  for (const commit of approved) {
    const base = await runGit(root, ["merge-base", commit, target]).catch(() => null);
    if (base === null) continue;
    if ((await changedLines(root, base.trim(), commit)) === landedChange) copies.push(commit);
  }
  return copies;
}

/**
 * Of the approved commits, those that carry `commit` in their history and that the default branch
 * holds: the result landed as part of them, so an approval of one covers it (pli_7b9dc1e7). On
 * 2026-12-08 #1514 landed 13126c77b, the approved child of the result f4b5c5bb0, and a look gave
 * the reviewer a review of 13126c77b..f4b5c5bb0. A later commit the default branch does not hold
 * covers nothing, since the result landed without it; a pair Git cannot read counts nothing.
 */
async function landedCarriers(
  root: string,
  commit: string,
  approved: readonly string[],
): Promise<string[]> {
  const carriers: string[] = [];
  for (const later of approved) {
    if ((await within(root, commit, later)) !== true) continue;
    if ((await onDefaultBranch(root, [later])).held.has(later)) carriers.push(later);
  }
  return carriers;
}

/**
 * Of each commit among `commits`, the commits whose approval covers it, and the merges that stopped
 * them. A merge commit lands what it merged in unchanged. Of `approved`, a commit the merge lands
 * as a rebased copy of the same change counts too, and so does a later commit the default branch
 * holds that carries the commit. A commit Git cannot read lands nothing, so the rules stay as
 * strict as without it; a merge Git cannot merge again is never counted, and its miss says why
 * (rule_71ba2fb3).
 */
export async function landedBy(
  root: string,
  commits: readonly (string | null)[],
  approved: readonly (string | null)[] = [],
): Promise<LandedReading> {
  const landed = new Map<string, readonly string[]>();
  const misses = new Map<string, readonly LandedMiss[]>();
  const candidates = [...new Set(approved)].filter(
    (commit): commit is string => commit !== null && COMMIT.test(commit),
  );
  for (const commit of new Set(commits)) {
    if (commit === null || !COMMIT.test(commit)) continue;
    const read = await landedOne(root, commit);
    const others = candidates.filter((one) => one !== commit && !read.merged.includes(one));
    const own = await rebasedCopies(root, commit, others);
    const later = await landedCarriers(
      root,
      commit,
      others.filter((one) => !own.includes(one)),
    );
    const merged = [...read.merged, ...own, ...later];
    if (merged.length > 0) landed.set(commit, merged);
    if (read.misses.length > 0) misses.set(commit, read.misses);
  }
  return { landed, misses };
}

/** The commits the reviews of these records approved by name, which a rebased copy may land. */
export function approvedCommitsOf(ledger: WorkLedger, itemIds: readonly string[]): string[] {
  const commits: string[] = [];
  for (const review of reviewsOf(ledger, ...itemIds))
    for (const { verdict, commit } of review.verdicts)
      if (verdict === "approve" && commit !== null) commits.push(commit);
  return commits;
}

const REASONS: Readonly<Record<LandedMissCode, string>> = {
  merge_resolved_by_hand:
    "its result differs from Git's own merge, such as a conflict resolved by hand",
  merge_brings_other_work: "it merges in commits the target branch did not hold",
  merge_octopus: "it has more than two parents, which Git cannot merge again",
  merge_unreadable: "Git could not merge it again to compare (this needs Git 2.36 or later)",
  merge_chain_too_long: `more than ${MAXIMUM_MERGES} merges lie behind the landed head`,
};

/** One line for each merge that kept an approval from counting, with its code. */
export function landedMissText(misses: readonly LandedMiss[]): string[] {
  return misses.map(
    ({ merge, code }) =>
      `Git did not count merge ${merge} as carrying what came before it: ${REASONS[code]} (${code}).`,
  );
}

/** The remote's copy of the default branch as last fetched; nothing here fetches it. */
export const DEFAULT_TRACKING_REF = "refs/remotes/origin/main";
/** The refs the default branch can mean: the local branch and the remote's copy. */
export const DEFAULT_BRANCH_REFS = ["refs/heads/main", DEFAULT_TRACKING_REF] as const;

/** What Git says of the default branch for some commits (ADR-0737). */
export interface DefaultBranchReading {
  /** The commits a ref of the default branch holds. */
  readonly held: ReadonlySet<string>;
  /**
   * The commits no ref of the default branch answered for: Git cannot read the commit, neither ref
   * is there, or Git failed. Each caller decides what not knowing means; none counts it as held.
   */
  readonly unknown: ReadonlySet<string>;
}

/**
 * ADR-0737: which of these commits the default branch holds, locally or in the remote's copy as of
 * the last fetch, and for which Git gave no answer. No fetch runs: a merge made on the forge is
 * seen after some fetch. `merge-base --is-ancestor` exits 0 for held, 1 for not held, and anything
 * else, 128 for a commit it cannot read or a missing ref, when it cannot tell; only a ref that
 * answered 1 says a commit is not held (pli_20e2ba47). With `kept`, each ref's tip is read once
 * and Git is asked of that tip, and a definite answer is kept while the tip stays (pli_48ffcee4).
 */
export async function onDefaultBranch(
  root: string,
  commits: readonly string[],
  kept?: DefaultBranchAnswers,
): Promise<DefaultBranchReading> {
  const held = new Set<string>();
  const unknown = new Set<string>();
  const asked = [...new Set(commits)];
  const at =
    kept === undefined || !asked.some((commit) => COMMIT.test(commit))
      ? null
      : await kept.at(root, DEFAULT_BRANCH_REFS);
  for (const commit of asked) {
    const answers: (boolean | null)[] = [];
    if (COMMIT.test(commit))
      for (const ref of DEFAULT_BRANCH_REFS) {
        answers.push(
          at === null ? await within(root, commit, ref) : await answerAt(at, root, commit, ref),
        );
        if (answers.at(-1) === true) break;
      }
    if (answers.includes(true)) held.add(commit);
    else if (!answers.includes(false)) unknown.add(commit);
  }
  return { held, unknown };
}

/**
 * Git's answer for the commit at the tip the ref named when it was read, kept or asked. A ref that
 * was not there gets no answer, as `merge-base` exits 128 for it, without asking.
 */
async function answerAt(
  at: RefAnswersAt,
  root: string,
  commit: string,
  ref: string,
): Promise<boolean | null> {
  const known = at.known(ref, commit);
  if (known !== undefined) return known;
  const tip = at.tip(ref);
  if (tip === undefined) return null;
  const answer = await within(root, commit, tip);
  at.keep(ref, commit, answer);
  return answer;
}
