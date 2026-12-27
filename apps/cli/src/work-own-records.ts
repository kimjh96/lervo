// The work records of one agent in one conversation, as that agent sees them (ADR-0700). Nobody
// else's work is shown to it.
import { messageText } from "@lervo/message-catalog";
import {
  openRecords,
  delegateHolds,
  heldWait,
  openReviews,
  type HandedWaitKind,
  sameParty,
  waitingFor,
  workOf,
  type WorkAgent,
  type WorkLedger,
  type WorkRecord,
} from "@lervo/repository-knowledge";

import { questionEndedText, type QuestionEnded } from "./work-answer-words.js";
import { problemStandingText, type ProblemStanding } from "./work-problem-reason.js";
import { ownerAskedText, questionAskedText, type QuestionAsked } from "./work-question-words.js";
import { handedWaitHint } from "./work-wait-text.js";

export interface OwnWork {
  /** Its move now. */
  readonly move: readonly WorkRecord[];
  /** Its own work, which waits for other work or for another's answer. */
  readonly waits: readonly WorkRecord[];
  /** What waits for the owner that it may take up again when the owner answers. */
  readonly forOwner: readonly WorkRecord[];
  /** Work it gave to others, who have the move. */
  readonly given: readonly WorkRecord[];
  /**
   * What else the owner holds, for the owner's delegate to take, send back, or drop for the owner
   * (ADR-0765); empty for any other agent.
   */
  readonly ownerHeld: readonly WorkRecord[];
  /** The records whose last turn waits for what it left running (pli_cd30d7e1). IDs only. */
  readonly background: readonly string[];
  /** The records that hold a wait the agent handed Lervo (ADR-0730): what for, and until when. */
  readonly handed: readonly HandedWaitLine[];
}

export interface HandedWaitLine {
  readonly itemId: string;
  readonly on: HandedWaitKind;
  readonly until: string;
  /** The commit a landed wait waits for; null for any other wait. */
  readonly commit: string | null;
}

function waits(ledger: WorkLedger, record: WorkRecord): boolean {
  if (heldWait(ledger, record.itemId) !== null) return true;
  if (record.urgent) return false;
  return record.result === null
    ? sameParty(record.with, record.worker) && waitingFor(ledger, record).length > 0
    : openReviews(ledger, record.itemId).length > 0;
}

/** The agent's open records, oldest first; `ownerDelegate` says it acts for the owner. */
export function ownWork(ledger: WorkLedger, agent: WorkAgent, ownerDelegate = false): OwnWork {
  const { mine, waitingForOwner } = workOf(ledger, agent);
  const move = mine.filter((record) => !waits(ledger, record));
  const open = openRecords(ledger);
  const oldest = (records: readonly WorkRecord[]) =>
    [...records].sort(
      (left, right) =>
        left.createdAt.localeCompare(right.createdAt) || left.itemId.localeCompare(right.itemId),
    );
  const withOther = open.filter(
    (record) =>
      record.with.kind === "agent" &&
      sameParty(record.worker, agent) &&
      !sameParty(record.with, agent),
  );
  const held = mine.flatMap(({ itemId }) => {
    const wait = heldWait(ledger, itemId);
    return wait === null ? [] : [{ itemId, wait }];
  });
  const background = held.flatMap(({ itemId, wait }) => (wait.on === null ? [itemId] : []));
  const handed = held.flatMap(({ itemId, wait: { on, until, commit } }) =>
    on === null ? [] : [{ itemId, on, until, commit }],
  );
  return {
    background,
    handed,
    move: oldest(move),
    waits: oldest([...mine.filter((record) => !move.includes(record)), ...withOther]),
    forOwner: oldest(waitingForOwner),
    given: oldest(
      open.filter(
        (record) =>
          sameParty(record.requester, agent) &&
          !sameParty(record.worker, agent) &&
          !sameParty(record.with, agent) &&
          !waitingForOwner.includes(record),
      ),
    ),
    ownerHeld: oldest(
      open.filter(
        (record) => delegateHolds(record, ownerDelegate) && !waitingForOwner.includes(record),
      ),
    ),
  };
}

/**
 * What the agent does with a record that is its move. A record whose question another agent just
 * ended says that answer, with its words (pli_d1c21572), and a question to answer says what it asks
 * (pli_eb6c143a).
 */
export function moveHint(
  record: WorkRecord,
  answers: readonly QuestionEnded[] = [],
  questions: readonly QuestionAsked[] = [],
  problems: readonly ProblemStanding[] = [],
): string {
  const hint = plainMoveHint(record, answers, questions);
  const problem = problems.find(({ itemId }) => itemId === record.itemId);
  return problem === undefined
    ? hint
    : messageText("workHint.withProblems", { hint, problems: problemStandingText(problem) });
}

function plainMoveHint(
  record: WorkRecord,
  answers: readonly QuestionEnded[],
  questions: readonly QuestionAsked[],
): string {
  if (record.result !== null) return messageText("workHint.result");
  const answer = answers.find(({ itemId }) => itemId === record.itemId);
  if (answer !== undefined) return questionEndedText(answer);
  if (record.question) {
    const asked = questions.find(({ itemId }) => itemId === record.itemId);
    return asked === undefined ? messageText("workHint.question") : questionAskedText(asked);
  }
  return sameParty(record.with, record.worker)
    ? messageText("workHint.do")
    : messageText("workHint.decide");
}

/** What a waiting record of this agent waits for. */
export function waitHint(
  record: WorkRecord,
  agent: WorkAgent,
  own: Pick<OwnWork, "background" | "handed">,
): string {
  if (own.background.includes(record.itemId)) return messageText("workHint.background");
  const handed = own.handed.find(({ itemId }) => itemId === record.itemId);
  if (handed !== undefined) return handedWaitHint(handed);
  if (record.with.kind === "agent" && !sameParty(record.with, agent))
    return messageText("work.list.with", { party: record.with.agentId });
  return record.result === null ? messageText("workHint.under") : messageText("workHint.review");
}

/** Why a record waits for the owner, with what it asks when `questions` holds it. */
export function ownerHint(record: WorkRecord, questions: readonly QuestionAsked[] = []): string {
  if (record.stopped !== null) return messageText("workHint.ownerStopped");
  if (record.question) {
    const asked = questions.find(({ itemId }) => itemId === record.itemId);
    return asked === undefined ? messageText("workHint.askedOwner") : ownerAskedText(asked);
  }
  return record.result === null
    ? messageText("workHint.stopped")
    : messageText("workHint.resultWithOwner");
}
