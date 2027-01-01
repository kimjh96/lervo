import { Presence } from "@lervo/ui";

import styles from "./QuestionDock.module.css";
import { useDrafts } from "./drafts";
import { useAnswerQuestion, useQuestions } from "../questions-context";
import { QuestionCard } from "../QuestionCard";

/**
 * The place above the reply card that holds the waiting questions' card. The card floats on glass
 * over the conversation, as the reply card does: it rises from its bottom edge as its glass rises
 * from nothing, and leaves by its glass, the same motion played forward (ADE motion, principle 13).
 * It is docked with the reply card, so its room opens and closes with it, and the conversation's end
 * goes up and down with that room instead of by the whole card in one frame (pli_f4ffcbf7). What the owner chose for each
 * question stays while they move between askers, until its question no longer waits.
 */
export function QuestionDock(props: {
  /** The reply card holds text, so its send takes the accent and the card's action stays quiet. */
  replyWriting?: boolean | undefined;
}) {
  const { threads, shown, show } = useQuestions();
  const answer = useAnswerQuestion();
  const { waiting } = threads;
  const drafts = useDrafts(waiting);
  const question = waiting.find((each) => each.itemId === shown) ?? null;
  return (
    <Presence arrival="rise" docked className={styles.place}>
      {answer === undefined || question === null ? null : (
        <QuestionCard
          question={question}
          waiting={waiting}
          draft={drafts.draftOf(question)}
          sent={drafts.isSent(question)}
          replyWriting={props.replyWriting === true}
          onSent={drafts.markSent}
          onDraft={(draft) => drafts.keep(question, draft)}
          onShow={(itemId) => show(itemId, "tab")}
        />
      )}
    </Presence>
  );
}
