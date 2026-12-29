import type { ConversationItem } from "@lervo/session-host-contract";
import { shallow } from "zustand/shallow";

import { type HeldWord, type HeldWords, heldWordOf } from "../model/held-words";
import { type MentionJudgment, sameJudgment } from "../model/mention-judgments";
import { type QuestionsView, type RowQuestion, rowQuestion } from "./questions-context";
import type { useTimeline } from "./timeline";

/** What one row reads of the conversation around its item. */
export interface RowReads {
  /** Whether the speaker changes at the item, so its row names who speaks. */
  readonly speaks: boolean;
  /** The agent the timeline names as the item's speaker, if any. */
  readonly agentId: string | undefined;
  /** The core's judgment of the mentions in the item, if any. */
  readonly judgment: MentionJudgment | undefined;
  /** Whether the item says nothing any more (`itemsOver`). */
  readonly over: boolean;
  /** The line the item folds behind, if any. */
  readonly held: HeldWord | undefined;
  /** The question with choices the item asks or answers, if any. */
  readonly question: RowQuestion | undefined;
}

/**
 * What the row of `item` reads. The timeline and what is worked out from it are made again for
 * every item that arrives, so a row takes only its own part of them and never one of them whole.
 */
export function rowReads(
  { itemId }: ConversationItem,
  room: Pick<ReturnType<typeof useTimeline>, "changes" | "speakers" | "judgments">,
  over: ReadonlySet<string>,
  held: HeldWords,
  questions: QuestionsView,
): RowReads {
  return {
    speaks: room.changes.has(itemId),
    agentId: room.speakers.get(itemId),
    judgment: room.judgments.get(itemId),
    over: over.has(itemId),
    held: heldWordOf(held, itemId),
    question: rowQuestion(questions, itemId),
  };
}

/** Whether a row's question is the same as before, with the same become of it. */
function sameQuestion(before: RowQuestion | undefined, after: RowQuestion | undefined): boolean {
  if (before === undefined || after === undefined) return before === after;
  const { fate: became, answer: answered, ...was } = before;
  const { fate, answer, ...now } = after;
  return shallow(was, now) && shallow(became, fate) && shallow(answered, answer);
}

/** Whether a row reads the same as before, however often it was worked out again. */
export function sameReads(before: RowReads, after: RowReads): boolean {
  const { judgment: judged, held: folded, question: asked, ...was } = before;
  const { judgment, held, question, ...now } = after;
  return (
    shallow(was, now) &&
    shallow(folded, held) &&
    sameJudgment(judged, judgment) &&
    sameQuestion(asked, question)
  );
}
