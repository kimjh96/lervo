// pli_78809554: a result whose commit the default branch holds while its reviews do not approve
// it. Before, a look skipped such a result and called nobody, so a merge of a head past the one a
// reviewer approved waited on nobody, whatever path landed it: on 2026-12-08 #1465 landed its head
// 2427e04ac while Bora's approval named 655957752, and only its worker noticed. Now each reviewer
// whose word holds it is given a review of what landed: of the commits after the one it approved,
// or of the landed head when its problem held. When no reviewer can be given one, because only the
// worker's own word or that of a reviewer that is gone holds it, the worker is asked once to find
// another reviewer, since only another reviewer's approval answers those words.
import { canonicalJson, sha256 } from "./integrity.js";
import type { HoldingWord, WorkLanded } from "./work-record-approval.js";
import { FRESH, type WorkDraft } from "./work-record-draft.js";
import type { WorkAgent, WorkRecord } from "./work-record.js";

/** One review per record, landed commit, and reviewer, so a later look never starts it again. */
export function landedReviewId(itemId: string, commit: string, reviewer: string): string {
  return `pli_${sha256(canonicalJson({ landedReview: itemId, commit, reviewer })).slice(7, 31)}`;
}

/** One ask per record and landed commit for its worker to find another reviewer. */
export function landedReviewerAskId(itemId: string, commit: string): string {
  return `pli_${sha256(canonicalJson({ landedReviewer: itemId, commit })).slice(7, 31)}`;
}

/** What the review asks: the range after the approved commit, or the landed head alone. */
function asked(
  record: WorkRecord,
  word: HoldingWord,
  commit: string,
  head: string,
): { readonly title: string; readonly doneWhen: string } {
  const landedWith = head === commit ? "" : ` with ${commit}`;
  const from = word.holds === "other" ? word.commit : null;
  if (from === null)
    return {
      title: `Review ${head.slice(0, 9)}, which landed for ${record.itemId} before you approved it`,
      doneWhen: `A verdict on ${head}: it landed${landedWith} while your word did not approve it`,
    };
  return {
    title: `Review ${from.slice(0, 9)}..${head.slice(0, 9)}, which landed for ${record.itemId} past your approval`,
    doneWhen: `A verdict on ${head}: it landed${landedWith}, and your approval named ${from}`,
  };
}

/** The agent reviewers whose word another review of what landed can answer. */
const reviewable = (holding: readonly HoldingWord[]) =>
  holding.filter(
    (word): word is HoldingWord & { readonly by: WorkAgent } =>
      (word.holds === "other" || word.holds === "problem") && word.by.kind === "agent",
  );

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
  landed: WorkLanded,
  now: string,
): string[] {
  const worker = record.worker;
  if (worker.kind !== "agent" || holding.some(({ holds }) => holds === "open")) return [];
  // A merge commit lands the head it merged in; that head is what the reviewer reads.
  const head = landed.get(commit)?.[0] ?? commit;
  const reviewers = reviewable(holding);
  if (reviewers.length === 0)
    return askForReviewer(draft, record, worker, landedReviewerAskId(record.itemId, commit), {
      title: `Find another reviewer for ${head.slice(0, 9)}, which landed for ${record.itemId} unapproved`,
      doneWhen: `Another reviewer's verdict on ${head}: no word that holds it can be asked again`,
      createdAt: now,
    });
  const started: string[] = [];
  for (const word of reviewers) {
    const reviewer = word.by;
    const itemId = landedReviewId(record.itemId, commit, reviewer.agentId);
    if (draft.ledger.records.has(itemId)) continue;
    draft.create({
      itemId,
      ...asked(record, word, commit, head),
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
