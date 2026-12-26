import { type WorkAgent, type WorkLedger, type WorkParty, type WorkRecord } from "./work-record.js";
import { refuseWork, type WorkMove } from "./work-record-draft.js";
import { childrenOf, partyGone, reviewsOf } from "./work-record-links.js";
import { openReviews } from "./work-record-shown.js";

/**
 * ADR-0700: whether what a record brings is approved. A result may always be given; it closes only
 * once every reviewer's last word approves its commit. A reviewer's problem stays until that
 * reviewer approves, whatever became of the review record.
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
 * Of each commit a result names, the commits whose approval covers it. For a merge commit, those it
 * lands unchanged: the head it merged in, and what that head carries through Git's own merges of
 * the target (pli_9d2c82ed). For any result, an approved later commit the default branch holds that
 * carries it, since the result landed as part of that commit (pli_7b9dc1e7). Only Git can say, so
 * the caller that reads Git passes it; without it, such an approval is not seen as one.
 */
export type WorkLanded = ReadonlyMap<string, readonly string[]>;

const NOTHING_LANDED: WorkLanded = new Map();

/** One verdict said on a review of the record, and its place among that review's verdicts. */
interface Said {
  readonly review: WorkRecord;
  readonly index: number;
  readonly verdict: WorkRecord["verdicts"][number];
}

/** Every verdict that counts on the record, oldest first: a dropped review's approval says nothing. */
function said(ledger: WorkLedger, itemId: string): Said[] {
  const all = reviewsOf(ledger, itemId).flatMap((review) => {
    const dropped = review.state === "cancelled" || review.state === "aside";
    return review.verdicts.flatMap((verdict, index) =>
      dropped && verdict.verdict === "approve" ? [] : [{ review, index, verdict }],
    );
  });
  return all.sort((left, right) => left.verdict.at.localeCompare(right.verdict.at));
}

/** Each reviewer's last word on the record. */
function words(ledger: WorkLedger, record: WorkRecord): Word[] {
  const latest = new Map<string, Word>();
  for (const { review, index, verdict } of said(ledger, record.itemId)) {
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
    const theirs = said(ledger, work).filter(({ verdict }) => verdict.by.agentId === agentId);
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

/** What only Git can say of the problem; empty when the ledger alone decides. */
export function problemQuestions(
  ledger: WorkLedger,
  record: WorkRecord,
  problem: GivenProblem,
): ProblemQuestion[] {
  return problemsSaid(ledger, record, problem).flatMap((given) => {
    const { work, commit, approvals } = given;
    if (commit === null || approvals.length === 0) return [];
    if (approvals.some((one) => answersProblem(ledger, given, one, NO_PROBLEM_ANSWERS))) return [];
    const approved = approvals.flatMap(({ verdict }) => verdict.commit ?? []).reverse();
    const result = ledger.records.get(work)?.result?.commit ?? null;
    return [{ problem: commit, approved: [...new Set(approved)], result }];
  });
}

/**
 * Whether a problem that an agent gave and that called `record` still stands. It stands until the same
 * reviewer later approves the work it was said on, in that review or another one, by an approval
 * that answers it ({@link answersProblem}); nobody else's approval does. One whose reason was lost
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
    given.some((one) => !one.approvals.some((by) => answersProblem(ledger, one, by, answers)))
  );
}

/** Whether `word` approves result number `number` of the record, whose commit is `commit`. */
function covers(
  word: Pick<Word, "commit" | "about">,
  commit: string | null,
  number: number,
  landed: WorkLanded,
): boolean {
  // It approved the result it speaks of, never a later one, also when that one has no commit.
  if (word.commit === null) return number === word.about;
  if (word.commit === commit) return true;
  return commit !== null && (landed.get(commit) ?? []).includes(word.commit);
}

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
   * reviewer's approval of this commit answers.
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
  const approves = (word: Word) => word.approves && covers(word, commit, number, landed);
  // Nobody approves its own work, and another may speak for a reviewer that is gone.
  const own = (word: Word) => word.by.agentId === record.worker.agentId;
  const approved = all.some((word) => approves(word) && !own(word));
  const held = all
    .filter((word) => (own(word) || word.gone ? !approved : !approves(word)))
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

/**
 * The approvals that do not name the result's commit itself: none, one it lands, or another one.
 * The requester's call shows them, so what its turn end takes, or leaves open, is never silent.
 */
export function approvalsBeside(
  ledger: WorkLedger,
  record: WorkRecord,
  landed: WorkLanded = NOTHING_LANDED,
): {
  readonly by: WorkAgent;
  readonly commit: string | null;
  readonly counts: boolean;
}[] {
  const commit = record.result?.commit ?? null;
  return words(ledger, record)
    .filter((word) => word.approves && word.commit !== commit)
    .map((word) => ({
      by: word.by,
      commit: word.commit,
      counts: covers(word, commit, currentResult(ledger, record), landed),
    }));
}
