// pli_78809554: a result whose commit the default branch holds while its reviews do not approve
// it. Before, a look skipped such a result and called nobody, so a merge of a head past the one a
// reviewer approved waited on nobody, whatever path landed it: on 2026-12-08 #1465 landed its head
// 2427e04ac while Bora's approval named 655957752, and only its worker noticed. Now each reviewer
// whose word holds it is given a review of what landed: of the commits after the one it approved,
// or of the landed head when its problem held. When no reviewer can be given one, because only the
// worker's own word or that of a reviewer that is gone holds it, the worker is asked once to find
// another reviewer, since only another reviewer's approval answers those words.
import { messageText } from "@lervo/message-catalog";

import { canonicalJson, sha256 } from "./integrity.js";
import { shortCommit } from "./short-commit.js";
import type { HoldingWord, WorkLanded } from "./work-record-approval.js";
import { FRESH, type WorkDraft } from "./work-record-draft.js";
import type { WorkAgent, WorkLedger, WorkRecord } from "./work-record.js";

/** One review per record, landed commit, and reviewer, so a later look never starts it again. */
export function landedReviewId(itemId: string, commit: string, reviewer: string): string {
  return `pli_${sha256(canonicalJson({ landedReview: itemId, commit, reviewer })).slice(7, 31)}`;
}

/** One ask per record and landed commit for its worker to find another reviewer. */
export function landedReviewerAskId(itemId: string, commit: string): string {
  return `pli_${sha256(canonicalJson({ landedReviewer: itemId, commit })).slice(7, 31)}`;
}

/** An approved commit and the head that landed past it, which a review may name as one range. */
export interface LandedRange {
  readonly approved: string;
  readonly head: string;
}

/**
 * Whether Git says each range's head has its approved commit in its history, by
 * {@link landedRangeKey}. A range Git gave no answer for is not in it, and no review says either.
 */
export type LandedFollows = ReadonlyMap<string, boolean>;

export const landedRangeKey = ({ approved, head }: LandedRange): string => `${approved}..${head}`;

/** Which review the landed head needs from the commit its reviewer approved, when there is one. */
type LandedCase = "notApproved" | "pastApproval" | "withoutApproved" | "historyUnknown";

/**
 * The range after the approved commit when the landed head has it in its history, or the landed
 * head alone. A head without it, such as a branch written again, is no range, and a review that
 * called it one said something Git does not (pli_c1c632c0).
 */
function landedCase(approved: string | null, head: string, follows: LandedFollows): LandedCase {
  if (approved === null) return "notApproved";
  const follow = follows.get(landedRangeKey({ approved, head }));
  if (follow === undefined) return "historyUnknown";
  return follow ? "pastApproval" : "withoutApproved";
}

/** What the review asks; the record keeps these texts, so a later wording never changes them. */
function asked(
  record: WorkRecord,
  word: HoldingWord,
  commit: string,
  head: string,
  follows: LandedFollows,
): { readonly title: string; readonly doneWhen: string } {
  const approved = word.holds === "other" ? word.commit : null;
  const values = {
    itemId: record.itemId,
    head,
    shortHead: shortCommit(head),
    merge: head === commit ? "no" : "yes",
    commit,
    ...(approved === null ? {} : { approved, shortApproved: shortCommit(approved) }),
  };
  const landed = landedCase(approved, head, follows);
  return {
    title: messageText(`landedReview.${landed}.title`, values),
    doneWhen: messageText(`landedReview.${landed}.doneWhen`, values),
  };
}

/** The agent reviewers whose word another review of what landed can answer. */
const reviewable = (holding: readonly HoldingWord[]) =>
  holding.filter(
    (word): word is HoldingWord & { readonly by: WorkAgent } =>
      (word.holds === "other" || word.holds === "problem") && word.by.kind === "agent",
  );

/** The head a landed commit brought: a merge commit lands the head it merged in. */
const landedHead = (commit: string, landed: WorkLanded): string =>
  landed.covering.get(commit)?.[0] ?? commit;

/** The words another review of what landed answers and that have none yet; none beside an open one. */
function wordsToAsk(
  ledger: WorkLedger,
  record: WorkRecord,
  commit: string,
  holding: readonly HoldingWord[],
) {
  if (record.worker.kind !== "agent" || holding.some(({ holds }) => holds === "open")) return [];
  return reviewable(holding).filter(
    ({ by }) => !ledger.records.has(landedReviewId(record.itemId, commit, by.agentId)),
  );
}

/** The ranges the reviews {@link reviewWhatLanded} is about to start would name, for Git to judge. */
export function rangesToAsk(
  ledger: WorkLedger,
  record: WorkRecord,
  commit: string,
  holding: readonly HoldingWord[],
  landed: WorkLanded,
): LandedRange[] {
  const head = landedHead(commit, landed);
  return wordsToAsk(ledger, record, commit, holding).flatMap((word) =>
    word.holds === "other" && word.commit !== null ? [{ approved: word.commit, head }] : [],
  );
}

/**
 * Gives each reviewer whose word holds the landed result a review of what landed, once. Nothing is
 * started while a review is still open, since that reviewer is already called. When no reviewer
 * can be given one, because only the worker's own word, a reviewer that is gone, or the owner's word
 * holds it, the worker is asked once to find another reviewer, which is what answers those words.
 * The review is the worker's, as if it asked for it, so its verdict calls the result's holder.
 * Returns the records it started.
 */
export function reviewWhatLanded(
  draft: WorkDraft,
  record: WorkRecord,
  commit: string,
  holding: readonly HoldingWord[],
  look: { readonly landed: WorkLanded; readonly follows: LandedFollows; readonly now: string },
): string[] {
  const { now } = look;
  const worker = record.worker;
  if (worker.kind !== "agent" || holding.some(({ holds }) => holds === "open")) return [];
  const head = landedHead(commit, look.landed);
  if (reviewable(holding).length === 0)
    return askForReviewer(draft, record, worker, landedReviewerAskId(record.itemId, commit), {
      title: messageText("landedReview.findReviewer.title", {
        shortHead: shortCommit(head),
        itemId: record.itemId,
      }),
      doneWhen: messageText("landedReview.findReviewer.doneWhen", { head }),
      createdAt: now,
    });
  const started: string[] = [];
  for (const word of wordsToAsk(draft.ledger, record, commit, holding)) {
    const reviewer = word.by;
    const itemId = landedReviewId(record.itemId, commit, reviewer.agentId);
    draft.create({
      itemId,
      ...asked(record, word, commit, head, look.follows),
      requester: worker,
      worker: reviewer,
      with: reviewer,
      parentId: record.itemId,
      after: [],
      state: "open",
      result: null,
      ...FRESH,
      question: false,
      urgent: false,
      stopped: null,
      reviews: record.itemId,
      verdicts: [],
      createdAt: now,
    });
    started.push(itemId);
  }
  return started;
}

/** The worker's own record asking it to find another reviewer, made once. */
function askForReviewer(
  draft: WorkDraft,
  record: WorkRecord,
  worker: WorkAgent,
  itemId: string,
  ask: { readonly title: string; readonly doneWhen: string; readonly createdAt: string },
): string[] {
  if (draft.ledger.records.has(itemId)) return [];
  draft.create({
    itemId,
    ...ask,
    requester: worker,
    worker,
    with: worker,
    parentId: record.itemId,
    after: [],
    state: "open",
    result: null,
    ...FRESH,
    question: false,
    urgent: false,
    stopped: null,
    reviews: null,
    verdicts: [],
  });
  return [itemId];
}
