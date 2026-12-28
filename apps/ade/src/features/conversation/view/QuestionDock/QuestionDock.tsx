import { useState } from "react";
import { Presence } from "@lervo/ui";

import { type Draft, EMPTY_DRAFT } from "../../model/questions";
import styles from "./QuestionDock.module.css";
import { useAnswerQuestion, useQuestions } from "../questions-context";
import { QuestionCard } from "../QuestionCard/QuestionCard";

/**
 * The place above the reply card that holds the waiting questions' card. The card floats on glass
 * over the conversation, as the reply card does: it rises from its bottom edge as its glass rises
 * from nothing, and leaves by its glass, the same motion played forward (ADE motion, principle 13). What the owner chose for each
 * question stays while they move between askers, until its question no longer waits.
 */
export function QuestionDock(props: {
  /** The reply card holds text, so its send takes the accent and the card's action stays quiet. */
  replyWriting?: boolean | undefined;
}) {
  const { threads, shown, show } = useQuestions();
  const answer = useAnswerQuestion();
  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(new Map());
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const { waiting } = threads;
  const question = waiting.find((each) => each.itemId === shown) ?? null;
  return (
    <Presence arrival="rise" className={styles.place}>
      {answer === undefined || question === null ? null : (
        <QuestionCard
          question={question}
          waiting={waiting}
          draft={drafts.get(question.itemId) ?? EMPTY_DRAFT}
          sent={sent.has(question.itemId)}
          replyWriting={props.replyWriting === true}
          onSent={(itemId) => setSent((all) => new Set(all).add(itemId))}
          onDraft={(draft) =>
            // A question that no longer waits forgets what was chosen for it.
            setDrafts((all) =>
              new Map(
                [...all].filter(([itemId]) => waiting.some((each) => each.itemId === itemId)),
              ).set(question.itemId, draft),
            )
          }
          onShow={(itemId) => show(itemId, "tab")}
        />
      )}
    </Presence>
  );
}
