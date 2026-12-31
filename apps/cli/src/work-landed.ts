// What a result's merge commit landed, as Git says (pli_a5c467f2, pli_9d2c82ed). The rules decide
// whether an approval counts; Git alone can say which commits a merge carries unchanged, so this
// port reads it and passes only the answer, with the reason for every merge it would not count.
import {
  childrenOf,
  reviewsOf,
  type WorkLanded,
  type WorkLedger,
} from "@lervo/repository-knowledge";

import type { RefAnswersAt } from "./work-default-branch-answers.js";
import {
  COMMIT_ID,
  DEFAULT_BRANCH_REFS,
  heldByDefaultBranch,
  within,
} from "./work-default-branch.js";
import { landedBeforeResult } from "./work-landed-before.js";
import type { LandedJudgments, LandedJudgmentsAt } from "./work-landed-judgments.js";
import { isGitsOwnMerge } from "./work-own-merge.js";
import { runGit } from "./workspace-base-git.js";

/** The most merges of the target branch followed back from a landed head. */
const MAXIMUM_MERGES = 32;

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

/** A result's commit, and the approved commits Git may say land with it: those of its own work. */
export interface ResultAsked {
  readonly commit: string | null;
  readonly approved?: readonly (string | null)[];
}

export interface LandedReading {
  /** Of each result commit, the commits it lands and those that had landed before it. */
  readonly landed: WorkLanded;
  /** Of each result commit, the merges that stopped what it lands, with the reason. */
  readonly misses: ReadonlyMap<string, readonly LandedMiss[]>;
}

/** What one result commit lands of itself, as {@link landedOne} reads it. */
interface LandedOne {
  readonly merged: readonly string[];
  readonly misses: readonly LandedMiss[];
}

/** How an approved commit relates to a result commit, as {@link landedBy} judges the pair. */
type LandedPair = "rebased_copy" | "holds_result" | "in_result" | "none";

/** Whether every Git call a judgment made answered; a call that did not sets `all` to false. */
interface CallsAnswered {
  all: boolean;
}

/** Judgments kept while the repository's history stays (pli_552afa3b). */
export type LandedKept = LandedJudgments<LandedOne, LandedPair>;

/**
 * `value`, marking the judgment unanswered when it is null. A judgment that met a call Git did not
 * answer still says what it found, as strictly as before, but it is not kept: the next look asks
 * again.
 */
function answered<Value>(value: Value | null, judged: CallsAnswered): Value | null {
  if (value === null) judged.all = false;
  return value;
}

async function parentsOf(root: string, commit: string): Promise<string[] | null> {
  const line = await runGit(root, ["rev-list", "--parents", "-n", "1", commit]).catch(() => null);
  const [named, ...parents] = line?.trim().split(/\s+/u) ?? [];
  return named === commit ? parents : null;
}

/** Why a two-parent merge is not Git's own merge of its parents; null when it is. */
async function remergeMiss(
  root: string,
  merge: string,
  judged: CallsAnswered,
): Promise<LandedMissCode | null> {
  const own = answered(await isGitsOwnMerge(root, merge), judged);
  if (own === null) return "merge_unreadable";
  return own ? null : "merge_resolved_by_hand";
}

/**
 * What one result commit lands. A merge lands what it merged in when it is Git's own merge. Behind
 * that head, each merge that only took in what the target already held, as Git's own merge, carries
 * its first parent unchanged, so an approval of that parent still holds. The walk stops at the
 * first commit of the branch's own, or at the first merge it cannot count, which it names.
 */
async function landedOne(root: string, commit: string, judged: CallsAnswered): Promise<LandedOne> {
  const parents = answered(await parentsOf(root, commit), judged);
  if (parents === null || parents.length < 2) return { merged: [], misses: [] };
  const miss = (merge: string, code: LandedMissCode) => [{ merge, code }];
  const [target, ...heads] = parents as [string, ...string[]];
  if (heads.length > 1) return { merged: [], misses: miss(commit, "merge_octopus") };
  const own = await remergeMiss(root, commit, judged);
  if (own !== null) return { merged: [], misses: miss(commit, own) };
  const merged = [heads[0]!];
  for (let tip = heads[0]!; ;) {
    if (merged.length > MAXIMUM_MERGES)
      return { merged, misses: miss(tip, "merge_chain_too_long") };
    const before = answered(await parentsOf(root, tip), judged);
    if (before === null) return { merged, misses: miss(tip, "merge_unreadable") };
    if (before.length < 2) return { merged, misses: [] };
    const [first, ...others] = before as [string, ...string[]];
    if (others.length > 1) return { merged, misses: miss(tip, "merge_octopus") };
    const held = answered(await within(root, others[0]!, target), judged);
    if (held === null) return { merged, misses: miss(tip, "merge_unreadable") };
    if (!held) return { merged, misses: miss(tip, "merge_brings_other_work") };
    const code = await remergeMiss(root, tip, judged);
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

/** The lines a two-parent merge adds to its first parent, the target it landed on. */
interface MergeChange {
  readonly target: string;
  readonly lines: string;
}

/** The change a merge lands; null for a commit that is not a two-parent merge or changes nothing. */
async function mergeChange(
  root: string,
  merge: string,
  judged: CallsAnswered,
): Promise<MergeChange | null> {
  const parents = answered(await parentsOf(root, merge), judged);
  if (parents === null || parents.length !== 2) return null;
  const target = parents[0]!;
  const lines = answered(await changedLines(root, target, merge), judged);
  return lines === null || lines === "" ? null : { target, lines };
}

/**
 * Whether the approved commit's own change, from where it left the target, has exactly the lines
 * the merge adds to its first parent: a rebased copy that lands that change unaltered
 * (pli_2bf49ea0). On 2026-12-05 #1178 landed rebased copies of its approved head, and the approval
 * needed a second review record. One line more, fewer, or different, and it does not count.
 */
async function isRebasedCopy(
  root: string,
  change: MergeChange,
  approved: string,
  judged: CallsAnswered,
): Promise<boolean> {
  const base = answered(
    await runGit(root, ["merge-base", approved, change.target]).catch(() => null),
    judged,
  );
  if (base === null) return false;
  return answered(await changedLines(root, base.trim(), approved), judged) === change.lines;
}

/** The change a merge lands, read once for all approved commits and only when one is judged. */
type ChangeOnce = () => Promise<{ readonly change: MergeChange | null; readonly all: boolean }>;

async function landedPair(
  root: string,
  commit: string,
  approved: string,
  changeOf: ChangeOnce,
  judged: CallsAnswered,
): Promise<LandedPair> {
  const { change, all } = await changeOf();
  if (!all) judged.all = false;
  if (change !== null && (await isRebasedCopy(root, change, approved, judged)))
    return "rebased_copy";
  if (answered(await within(root, commit, approved), judged) === true) return "holds_result";
  return answered(await within(root, approved, commit), judged) === true ? "in_result" : "none";
}

/** What the commit lands of itself: kept, or judged and kept when every Git call answered. */
async function judgedOne(
  root: string,
  commit: string,
  kept: LandedJudgmentsAt<LandedOne, LandedPair> | null,
): Promise<LandedOne> {
  const known = kept?.one(commit);
  if (known !== undefined) return known;
  const judged = { all: true };
  const read = await landedOne(root, commit, judged);
  if (judged.all) kept?.keepOne(commit, read);
  return read;
}

/** How each approved commit lands with the commit, kept or judged as {@link judgedOne} is. */
async function judgedPairs(
  root: string,
  commit: string,
  approved: readonly string[],
  kept: LandedJudgmentsAt<LandedOne, LandedPair> | null,
): Promise<Map<string, LandedPair>> {
  const pairs = new Map<string, LandedPair>();
  let change: ReturnType<ChangeOnce> | undefined;
  const changeOf: ChangeOnce = () =>
    (change ??= (async () => {
      const judged = { all: true };
      return { change: await mergeChange(root, commit, judged), all: judged.all };
    })());
  for (const other of approved) {
    const known = kept?.pair(commit, other);
    if (known !== undefined) {
      pairs.set(other, known);
      continue;
    }
    const judged = { all: true };
    const pair = await landedPair(root, commit, other, changeOf, judged);
    if (judged.all) kept?.keepPair(commit, other, pair);
    pairs.set(other, pair);
  }
  return pairs;
}

/**
 * Those of `later`, commits that hold a result in their history, that the default branch holds: the
 * result landed as part of them, so their approval covers it (pli_7b9dc1e7). On 2026-12-08 #1514
 * landed 13126c77b, the approved child of the result f4b5c5bb0, and a look gave the reviewer a
 * review of 13126c77b..f4b5c5bb0. A later commit the default branch does not hold covers nothing,
 * since the result landed without it. It is asked at every look, for the branch moves.
 */
async function carriersOf(
  root: string,
  later: readonly string[],
  at: RefAnswersAt | null,
): Promise<string[]> {
  const carriers: string[] = [];
  for (const commit of later)
    if ((await heldByDefaultBranch(root, commit, at)) === true) carriers.push(commit);
  return carriers;
}

const isCommit = (commit: string | null): commit is string =>
  commit !== null && COMMIT_ID.test(commit);

/** The approved commits asked for each commit; two results with one commit are asked as one. */
function approvedByCommit(results: readonly ResultAsked[]): Map<string, Set<string>> {
  const asked = new Map<string, Set<string>>();
  for (const { commit, approved = [] } of results) {
    if (!isCommit(commit)) continue;
    const candidates = asked.get(commit) ?? new Set<string>();
    for (const one of approved.filter(isCommit)) candidates.add(one);
    asked.set(commit, candidates);
  }
  return asked;
}

/** Those of `earlier`, commits in the result's history, that had landed before it. */
async function beforeOf(
  root: string,
  earlier: readonly string[],
  result: string,
  at: RefAnswersAt | null,
): Promise<string[]> {
  const before: string[] = [];
  for (const commit of earlier)
    if ((await landedBeforeResult(root, commit, result, at)) === true) before.push(commit);
  return before;
}

/**
 * Of each result's commit, the commits whose approval covers it, and the merges that stopped them.
 * A merge commit lands what it merged in unchanged. Of the commits approved for that result, one the
 * merge lands as a rebased copy of the same change counts too, and so does a later commit the
 * default branch holds that carries the commit. One that an earlier merge had landed before the
 * result was built on it covers nothing and is told apart (pli_66fd2b3d). Each pair costs several
 * Git calls, so a result is never paired with what was approved for another one. A commit Git
 * cannot read lands nothing, so the rules stay as
 * strict as without it; a merge Git cannot merge again is never counted, and its miss says why
 * (rule_71ba2fb3). With `kept`, a judgment made while every Git call answered is not made again
 * while the repository's history stays, also when the default branch moves (pli_e8dcd090).
 */
export async function landedBy(
  root: string,
  results: readonly ResultAsked[],
  kept?: LandedKept,
): Promise<LandedReading> {
  const covering = new Map<string, readonly string[]>();
  const before = new Map<string, readonly string[]>();
  const misses = new Map<string, readonly LandedMiss[]>();
  const asked = approvedByCommit(results);
  const at =
    kept === undefined || asked.size === 0 ? null : await kept.at(root, DEFAULT_BRANCH_REFS);
  for (const [commit, candidates] of asked) {
    const read = await judgedOne(root, commit, at);
    const others = [...candidates].filter((one) => one !== commit && !read.merged.includes(one));
    const pairs = await judgedPairs(root, commit, others, at);
    const related = (as: LandedPair) => others.filter((one) => pairs.get(one) === as);
    const merged = [
      ...read.merged,
      ...related("rebased_copy"),
      ...(await carriersOf(root, related("holds_result"), at?.answers ?? null)),
    ];
    if (merged.length > 0) covering.set(commit, merged);
    const earlier = await beforeOf(root, related("in_result"), commit, at?.answers ?? null);
    if (earlier.length > 0) before.set(commit, earlier);
    if (read.misses.length > 0) misses.set(commit, read.misses);
  }
  return { landed: { covering, before }, misses };
}

/** The commits the reviews of these records approved by name, which a rebased copy may land. */
export function approvedCommitsOf(ledger: WorkLedger, itemIds: readonly string[]): string[] {
  const commits: string[] = [];
  for (const review of reviewsOf(ledger, ...itemIds))
    for (const { verdict, commit } of review.verdicts)
      if (verdict === "approve" && commit !== null) commits.push(commit);
  return commits;
}

/**
 * What to ask Git of each record's result: its commit, with the commits approved on the record and
 * on the work under it (ADR-1026). On 2026-12-30 one turn end asked of 26 results each commit
 * approved for any of them, and Git took 342 seconds (pli_e8dcd090).
 */
export function resultsAsked(ledger: WorkLedger, itemIds: readonly string[]): ResultAsked[] {
  return itemIds.flatMap((itemId) => {
    const commit = ledger.records.get(itemId)?.result?.commit ?? null;
    if (commit === null) return [];
    const under = childrenOf(ledger, itemId).map((child) => child.itemId);
    return [{ commit, approved: approvedCommitsOf(ledger, [itemId, ...under]) }];
  });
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

// The default branch's reading moved to its own module; its callers keep this path.
export {
  DEFAULT_BRANCH_REFS,
  DEFAULT_TRACKING_REF,
  type DefaultBranchReading,
  landedFollows,
  onDefaultBranch,
} from "./work-default-branch.js";
