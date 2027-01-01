import { type WorkAgent, type WorkLedger, type WorkParty, type WorkRecord } from "./work-record.js";
import { refuseWork, type WorkMove } from "./work-record-draft.js";
import { childrenOf, partyGone, reviewsOf } from "./work-record-links.js";
import { openReviews } from "./work-record-shown.js";
import { type Said, saidOn, standingApproval } from "./work-record-verdicts.js";

/**
 * ADR-0700: whether what a record brings is approved. A result may always be given; it closes only
 * once every reviewer's last word approves its commit, or that reviewer approved the commit on any
 * record and found no problem since ({@link standingApproval}, ADR-1026). A reviewer's problem
 * stays until that reviewer approves, whatever became of the review record.
 *
 * An approval of its commit is one that names it, a commit that it lands as a merge, or a later
 * commit the default branch holds that carries it ({@link WorkLanded}). One that
 * names no commit approves only the result it speaks of: the one present when it was said, or else
 * the first one given after it (pli_a5c467f2). Neither ever matched before, so such a result never
 * closed. An approval of another commit, or of an earlier result, such as one before a fix, still
 * does not count.
 */
interface Word {
  readonly by: WorkAgent;
  readonly gone: boolean;
  readonly approves: boolean;
  /** The commit the verdict named; null when it named none. */
  readonly commit: string | null;
  /** The number of the record's result the verdict speaks of ({@link WorkLedger.resultOfVerdict}). */
  readonly about: number;
  readonly itemId: string;
}

/**
 * What Git says of the commits results name, by result commit. Only Git can say, so the caller that
 * reads Git passes it; without it, neither kind of approval is seen.
 */
export interface WorkLanded {
  /**
   * The commits whose approval covers the result. For a merge commit, those it lands unchanged: the
   * head it merged in, and what that head carries through Git's own merges of the target
   * (pli_9d2c82ed). For any result, an approved later commit the default branch holds that carries
   * it, since the result landed as part of that commit (pli_7b9dc1e7).
   */
  readonly covering: ReadonlyMap<string, readonly string[]>;
  /**
   * The approved commits that an earlier merge had landed before the result was built on it
   * (pli_66fd2b3d). Their approval stands for that part and does not cover the result.
   */
  readonly before: ReadonlyMap<string, readonly string[]>;
}

export const NOTHING_LANDED: WorkLanded = { covering: new Map(), before: new Map() };

/** Each reviewer's last word on the record. */
function words(ledger: WorkLedger, record: WorkRecord): Word[] {
  const latest = new Map<string, Word>();
  for (const { review, index, verdict } of saidOn(ledger, record.itemId)) {
    const { by, commit } = verdict;
    latest.set(by.agentId, {
      by,
      gone: partyGone(ledger, by),
      approves: verdict.verdict === "approve",
      commit,
      about: ledger.resultOfVerdict.get(review.itemId)?.[index] ?? 0,
      itemId: review.itemId,
    });
  }
  return [...latest.values()];
}

/** The reviews whose problem verdict may have called the record, as `callWaiting` calls. */
function reviewsCalling(ledger: WorkLedger, record: WorkRecord): WorkRecord[] {
  const under = childrenOf(ledger, record.itemId);
  const before = record.after.flatMap((itemId) => ledger.records.get(itemId) ?? []);
  const reviews = reviewsOf(ledger, record.itemId, ...under.map(({ itemId }) => itemId));
  const all = [record, ...under, ...before, ...reviews].filter(({ reviews }) => reviews !== null);
  return [...new Map(all.map((review) => [review.itemId, review])).values()];
}

/** What to ask Git about one problem: whether a later approval is of newer work or what landed. */
export interface ProblemQuestion {
  /** The commit the problem named. */
  readonly problem: string;
  /** The commits its reviewer approved on the same work after it, the latest first. */
  readonly approved: readonly string[];
  /** The commit of the result the work has now; null when it has none. */
  readonly result: string | null;
}

/** What Git said of the {@link ProblemQuestion}s; what it gave no answer for is not in it. */
export interface ProblemAnswers {
  /** The {@link approvedSinceKey} of each approved commit that is newer than the problem's. */
  readonly newer: ReadonlySet<string>;
  readonly landed: WorkLanded;
}

export const NO_PROBLEM_ANSWERS: ProblemAnswers = { newer: new Set(), landed: NOTHING_LANDED };

export const approvedSinceKey = (problem: string, approved: string): string =>
  `${problem}..${approved}`;

/** A problem an agent gave: `at` is when it was said, null when its reason was lost. */
export interface GivenProblem {
  readonly agentId: string;
  readonly at: string | null;
}

/** A verdict of a problem that may have called the record, and its reviewer's later approvals. */
interface ProblemSaid {
  readonly work: string;
  readonly commit: string | null;
  readonly approvals: readonly Said[];
}

function problemsSaid(
  ledger: WorkLedger,
  record: WorkRecord,
  { agentId, at }: GivenProblem,
): ProblemSaid[] {
  const works = new Set(reviewsCalling(ledger, record).map(({ reviews }) => reviews!));
  return [...works].flatMap((work) => {
    const theirs = saidOn(ledger, work).filter(({ verdict }) => verdict.by.agentId === agentId);
    return theirs.flatMap(({ verdict }, index) =>
      verdict.verdict === "problem" && (at === null || verdict.at === at)
        ? [
            {
              work,
              commit: verdict.commit,
              approvals: theirs.slice(index + 1).filter((one) => one.verdict.verdict === "approve"),
            },
          ]
        : [],
    );
  });
}

/**
 * Whether a later approval answers the problem. One of an older commit, still open in another
 * review, does not (Nari, pli_d1b5974c): it answers when it names no commit, when the problem named
 * none, when both name one commit, when Git says its commit is the newer, or when it approves the
 * result the work has now, as the closing gate counts it ({@link covers}).
 */
function answersProblem(
  ledger: WorkLedger,
  { work, commit }: ProblemSaid,
  { review, index, verdict }: Said,
  { newer, landed }: ProblemAnswers,
): boolean {
  const approved = verdict.commit;
  if (approved === null || commit === null || approved === commit) return true;
  if (newer.has(approvedSinceKey(commit, approved))) return true;
  const record = ledger.records.get(work);
  if (record === undefined) return false;
  const about = ledger.resultOfVerdict.get(review.itemId)?.[index] ?? 0;
  const result = record.result?.commit ?? null;
  return covers({ commit: approved, about }, result, currentResult(ledger, record), landed);
}

/**
 * Whether its reviewer approved, on any record since, the result the work has now, as the closing
 * gate counts it ({@link standingApproval}).
 */
function resultApproved(
  ledger: WorkLedger,
  { work }: ProblemSaid,
  agentId: string,
  landed: WorkLanded,
): boolean {
  const commit = ledger.records.get(work)?.result?.commit ?? null;
  return standingApproval(ledger, work, agentId, coveredBy(commit, landed)) !== null;
}

/** What only Git can say of the problem; empty when the ledger alone decides. */
export function problemQuestions(
  ledger: WorkLedger,
  record: WorkRecord,
  problem: GivenProblem,
): ProblemQuestion[] {
  return problemsSaid(ledger, record, problem).flatMap((given) => {
    const { work, commit, approvals } = given;
    const result = ledger.records.get(work)?.result?.commit ?? null;
    if (commit === null || (approvals.length === 0 && result === null)) return [];
    if (approvals.some((one) => answersProblem(ledger, given, one, NO_PROBLEM_ANSWERS))) return [];
    if (resultApproved(ledger, given, problem.agentId, NOTHING_LANDED)) return [];
    const approved = approvals.flatMap(({ verdict }) => verdict.commit ?? []).reverse();
    return [{ problem: commit, approved: [...new Set(approved)], result }];
  });
}

/**
 * Whether a problem that an agent gave and that called `record` still stands. It stands until the same
 * reviewer later approves the work it was said on, in that review or another one, by an approval
 * that answers it ({@link answersProblem}), or approves its result on any record; nobody else's approval does. One whose reason was lost
 * stands while any problem of theirs that may have called the record does. A problem whose review
 * is not found, or on whose commits Git gave no answer, stands: a list shows one too many rather
 * than hide one (pli_d1b5974c).
 */
export function problemStands(
  ledger: WorkLedger,
  record: WorkRecord,
  problem: GivenProblem,
  answers: ProblemAnswers,
): boolean {
  const given = problemsSaid(ledger, record, problem);
  return (
    given.length === 0 ||
    given.some(
      (one) =>
        !one.approvals.some((by) => answersProblem(ledger, one, by, answers)) &&
        !resultApproved(ledger, one, problem.agentId, answers.landed),
    )
  );
}

/** The commits whose approval approves a result that names `commit`; none when it names none. */
const coveredBy = (commit: string | null, landed: WorkLanded): readonly string[] =>
  commit === null ? [] : [commit, ...(landed.covering.get(commit) ?? [])];

/** Whether `word` approves result number `number` of the record, whose commit is `commit`. */
function covers(
  word: Pick<Word, "commit" | "about">,
  commit: string | null,
  number: number,
  landed: WorkLanded,
): boolean {
  // It approved the result it speaks of, never a later one, also when that one has no commit.
  if (word.commit === null) return number === word.about;
  return coveredBy(commit, landed).includes(word.commit);
}

/** Whether `word` approves a part of the result that had landed before it ({@link WorkLanded}). */
const landedBefore = (
  word: Pick<Word, "approves" | "commit">,
  commit: string | null,
  { before }: WorkLanded,
): boolean =>
  word.approves &&
  word.commit !== null &&
  commit !== null &&
  (before.get(commit) ?? []).includes(word.commit);

/** The number of the result the record has now, counted as `resultsGiven` counts. */
const currentResult = (ledger: WorkLedger, record: WorkRecord): number =>
  ledger.resultsGiven.get(record.itemId) ?? 0;

/**
 * Why one review keeps a result from closing, so a refusal and a call name the reviewer and its
 * word, not only the review record (pli_b62c4560): a handed review's record may be with an agent
 * that approved while the problem of the one before it still holds.
 */
export interface HoldingWord {
  /** The review the word was said on, or the review still open. */
  readonly itemId: string;
  /** The reviewer whose last word holds, or the agent with the open review. */
  readonly by: WorkParty;
  /**
   * `open`: the review has no verdict yet. `problem`: the reviewer's last word is a problem, which
   * stays until that reviewer approves. `other`: it approved another commit or an earlier result.
   * `own` and `gone`: the worker's own word, or that of a reviewer that is gone, which only another
   * reviewer's approval of this commit answers. So does it answer an `other` whose commit had
   * landed before the result was built on it.
   */
  readonly holds: "open" | "problem" | "other" | "own" | "gone";
  /** The commit the word named; null when it named none, or the review is open. */
  readonly commit: string | null;
  /** The agent the review record is with now, when it was handed on from `by`. */
  readonly with: WorkParty | null;
}

/** The agent `itemId`'s review record is with, when that is not `by`. */
function handedTo(ledger: WorkLedger, itemId: string, by: WorkAgent): WorkParty | null {
  const holder = ledger.records.get(itemId)?.worker;
  return holder === undefined || (holder.kind === "agent" && holder.agentId === by.agentId)
    ? null
    : holder;
}

/**
 * The words that keep this record from closing with this commit; none when it may close. A review
 * still open holds it first, and the words beside it are named too: a review handed on before its
 * new holder judged it still carries the problem of the one before (Bora on db75358d5).
 * `number` is the result judged: the current one, or the next one for a result not yet recorded.
 */
export function unapprovedWords(
  ledger: WorkLedger,
  record: WorkRecord,
  commit: string | null,
  landed: WorkLanded = NOTHING_LANDED,
  number: number = currentResult(ledger, record),
): HoldingWord[] {
  const open = openReviews(ledger, record.itemId).map(({ itemId, worker }): HoldingWord => ({
    itemId,
    by: worker,
    holds: "open",
    commit: null,
    with: null,
  }));
  const all = words(ledger, record);
  const approves = (word: Word) =>
    (word.approves && covers(word, commit, number, landed)) ||
    standingApproval(ledger, record.itemId, word.by.agentId, coveredBy(commit, landed)) !== null;
  // Nobody approves its own work, and another may speak for a reviewer that is gone, or for one
  // whose approved part had landed before the rest was built on it (pli_66fd2b3d).
  const own = (word: Word) => word.by.agentId === record.worker.agentId;
  const approved = all.some((word) => approves(word) && !own(word));
  const held = all
    .filter((word) =>
      own(word) || word.gone || landedBefore(word, commit, landed) ? !approved : !approves(word),
    )
    .map((word): HoldingWord => ({
      itemId: word.itemId,
      by: word.by,
      holds: own(word) ? "own" : word.gone ? "gone" : word.approves ? "other" : "problem",
      commit: word.commit,
      with: handedTo(ledger, word.itemId, word.by),
    }));
  return [...open, ...held];
}

/** The reviews that hold: those still open, or else those of every holding word. */
export function heldReviews(holding: readonly HoldingWord[]): string[] {
  const open = holding.filter(({ holds }) => holds === "open");
  return (open.length > 0 ? open : holding).map(({ itemId }) => itemId);
}

/** The reviews of {@link unapprovedWords} that keep this record from closing. */
export function unapprovedBy(
  ledger: WorkLedger,
  record: WorkRecord,
  commit: string | null,
  landed: WorkLanded = NOTHING_LANDED,
  number: number = currentResult(ledger, record),
): string[] {
  return heldReviews(unapprovedWords(ledger, record, commit, landed, number));
}

/** A result its reviewers' words hold, refused with the reviews and the words. */
export const notApproved = (record: WorkRecord, holding: readonly HoldingWord[]): WorkMove =>
  refuseWork("work_not_approved", record.itemId, heldReviews(holding), holding);

/** An approval a requester's call names, since the result does not show it by itself. */
export interface ApprovalBeside {
  readonly by: WorkAgent;
  readonly commit: string | null;
  readonly counts: boolean;
  /** Whether it approves a part of the result that had landed before it ({@link WorkLanded}). */
  readonly before: boolean;
  /** The record it was said on, when that is no review of this work; null when it is one. */
  readonly on: string | null;
}

/**
 * The approvals that do not name the result's commit itself: none, one it lands, or another one;
 * and those that let it close from another record (ADR-1026), with that record. The requester's
 * call shows them, so what its turn end takes, or leaves open, is never silent.
 */
export function approvalsBeside(
  ledger: WorkLedger,
  record: WorkRecord,
  landed: WorkLanded = NOTHING_LANDED,
): ApprovalBeside[] {
  const commit = record.result?.commit ?? null;
  const number = currentResult(ledger, record);
  return words(ledger, record).flatMap((word): ApprovalBeside[] => {
    const { by } = word;
    const covered = word.approves && covers(word, commit, number, landed);
    const own = by.agentId === record.worker.agentId;
    const standing =
      covered || own
        ? null
        : standingApproval(ledger, record.itemId, by.agentId, coveredBy(commit, landed));
    if (standing !== null) {
      const { review, verdict } = standing;
      const on = review.reviews === record.itemId ? null : review.itemId;
      return [{ by, commit: verdict.commit, counts: true, before: false, on }];
    }
    return word.approves && word.commit !== commit
      ? [
          {
            by,
            commit: word.commit,
            counts: covered,
            before: !covered && landedBefore(word, commit, landed),
            on: null,
          },
        ]
      : [];
  });
}
