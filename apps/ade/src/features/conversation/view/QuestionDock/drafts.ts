import { useState } from "react";

import type { ChoiceQuestion } from "../../model/question-fates";
import { type Draft, EMPTY_DRAFT } from "../../model/questions";
import { rowOf } from "../../model/row-names";

/**
 * What the owner chose for each waiting question, and whose answers went out. Both are kept by the
 * question's row (`rowOf`), since a session host that starts again can give its item ID to another
 * item, and the owner's answers then went from the card.
 */
export function useDrafts(waiting: readonly ChoiceQuestion[]) {
  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(new Map());
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  return {
    draftOf: (question: ChoiceQuestion): Draft => drafts.get(rowOf(question)) ?? EMPTY_DRAFT,
    isSent: (question: ChoiceQuestion): boolean => sent.has(rowOf(question)),
    keep: (question: ChoiceQuestion, draft: Draft): void =>
      // A question that no longer waits forgets what was chosen for it.
      setDrafts((all) =>
        new Map([...all].filter(([row]) => waiting.some((each) => rowOf(each) === row))).set(
          rowOf(question),
          draft,
        ),
      ),
    markSent: (question: ChoiceQuestion): void =>
      setSent((all) => new Set(all).add(rowOf(question))),
  };
}
