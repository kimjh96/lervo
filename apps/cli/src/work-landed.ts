// What a result's merge commit landed, as Git says (pli_a5c467f2, pli_9d2c82ed). The rules decide
// whether an approval counts; Git alone can say which commits a merge carries unchanged, so this
// port reads it and passes only the answer, with the reason for every merge it would not count.
import {
  approvedAsOtherWork,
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
import { allBrought, type HeldBefore, heldBefore } from "./work-held-before.js";
import { landedBeforeResult } from "./work-landed-before.js";
import type { LandedJudgments, LandedJudgmentsAt } from "./work-landed-judgments.js";
import {
  answered,
  type CallsAnswered,
  carriedBy,
  type LandedMiss,
  type LandedMissCode,
  MAXIMUM_MERGES,
  parentsOf,
  remergeMiss,
} from "./work-merge-reading.js";
import { runGit } from "./workspace-base-git.js";

/** A result's commit, and the approved commits Git may say land with it: those of its own work. */
export interface ResultAsked {
  readonly commit: string | null;
  readonly approved?: readonly (string | null)[];
  /** Whether the records say these commits are other work than `approved` was; no one asked, no. */
  readonly otherWork?: OtherWork;
}

/**
 * What the records say of commits that landed beside an approved one, and of all that landed
 * between it and them (`approvedAsOtherWork`).
 */
export type OtherWork = (
  approved: string,
  commits: readonly string[],
  between: readonly string[],
) => boolean;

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
/**
 * `heldBefore` is given when the result has the approved commit in its history, with what later
 * merges brought when that branch had held it as it was approved, and null otherwise.
 */
type LandedPair =
  "rebased_copy" | "holds_result" | "none" | { readonly heldBefore: HeldBefore | null };

/** Judgments kept while the repository's history stays (pli_552afa3b). */
export type LandedKept = LandedJudgments<LandedOne, LandedPair>;

/** What one result commit lands: a merge lands what the head it merged in carries, when it is Git's own merge. */
async function landedOne(root: string, commit: string, judged: CallsAnswered): Promise<LandedOne> {
  const parents = answered(await parentsOf(root, commit), judged);
  if (parents === null || parents.length < 2) return { merged: [], misses: [] };
  const miss = (code: LandedMissCode) => [{ merge: commit, code }];
  const [target, ...heads] = parents as [string, ...string[]];
  if (heads.length > 1) return { merged: [], misses: miss("merge_octopus") };
  const own = await remergeMiss(root, commit, judged);
  if (own !== null) return { merged: [], misses: miss(own) };
  const { commits, misses } = await carriedBy(root, heads[0]!, target, judged);
  return { merged: commits, misses };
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
  if (answered(await within(root, approved, commit), judged) !== true) return "none";
  return { heldBefore: await heldBefore(root, commit, approved, judged) };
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

/**
 * The approved commits asked for each commit, with what the records say of other work; two results
 * with one commit are asked as one.
 */
function approvedByCommit(results: readonly ResultAsked[]): Map<string, Map<string, OtherWork>> {
  const asked = new Map<string, Map<string, OtherWork>>();
  for (const { commit, approved = [], otherWork = () => false } of results) {
    if (!isCommit(commit)) continue;
    const candidates = asked.get(commit) ?? new Map<string, OtherWork>();
    for (const one of approved.filter(isCommit)) candidates.set(one, otherWork);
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
 * default branch holds that carries the commit. So does one the default branch held before that
 * merge, when all the merge brought is other work, approved as such (pli_a4486fed). Another one
 * that an earlier merge had landed before the result was built on it covers nothing and is told
 * apart (pli_66fd2b3d). Each pair costs several Git calls, so a result is never paired with what
 * was approved for another one. A commit Git cannot read lands nothing, so the rules stay as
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
    const others = [...candidates.keys()].filter(
      (one) => one !== commit && !read.merged.includes(one),
    );
    const pairs = await judgedPairs(root, commit, others, at);
    const related = (as: LandedPair) => others.filter((one) => pairs.get(one) === as);
    const inResult = others.filter((one) => typeof pairs.get(one) === "object");
    const besideOtherWork = inResult.filter((one) => {
      const pair = pairs.get(one);
      if (typeof pair !== "object" || pair.heldBefore === null) return false;
      const { brought, between } = pair.heldBefore;
      return allBrought(brought, (commits) => candidates.get(one)!(one, commits, between));
    });
    const merged = [
      ...read.merged,
      ...related("rebased_copy"),
      ...besideOtherWork,
      ...(await carriersOf(root, related("holds_result"), at?.answers ?? null)),
    ];
    if (merged.length > 0) covering.set(commit, merged);
    const open = inResult.filter((one) => !besideOtherWork.includes(one));
    const earlier = await beforeOf(root, open, commit, at?.answers ?? null);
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
    const approved = approvedCommitsOf(ledger, [itemId, ...under]);
    return [{ commit, approved, otherWork: otherWorkIn(ledger) }];
  });
}

/** What these records say of commits that landed beside an approved one. */
export const otherWorkIn =
  (ledger: WorkLedger): OtherWork =>
  (approved, commits, between) =>
    approvedAsOtherWork(ledger, approved, commits, between);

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

export type { LandedMiss, LandedMissCode } from "./work-merge-reading.js";
// The default branch's reading moved to its own module; its callers keep this path.
export {
  DEFAULT_BRANCH_REFS,
  DEFAULT_TRACKING_REF,
  type DefaultBranchReading,
  landedFollows,
  onDefaultBranch,
} from "./work-default-branch.js";
