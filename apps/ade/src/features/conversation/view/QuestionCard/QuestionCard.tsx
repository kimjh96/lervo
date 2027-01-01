import { useRef } from "react";
import { useIntl } from "react-intl";
import { FloatingCard, Presence } from "@lervo/ui";

import { rowOf } from "../../model/row-names";
import styles from "./QuestionCard.module.css";
import { useAskedFocus } from "../question-card-focus";
import { type QuestionCardProps, QuestionCardBody } from "../QuestionCardBody";
import { useAsker } from "../use-asker";

/**
 * The card that holds the agents' waiting questions above the reply card (Lervo ADE sessions,
 * "Questions"; approved mockup "B", pli_bfbc69c6). One question shows at a time. A tab names each
 * agent that asks, with how many questions it asks, and "Asked 2 hours ago" says how long its
 * questions have waited. "Back" and "Next" move between one agent's questions, and only the last
 * one's "Send answers" sends them, all at once, so nothing goes out per question. The reply card
 * stays under it, so the owner can answer in their own words or speak to anyone instead. The card
 * is glass that stays while what it shows changes.
 */
export function QuestionCard(props: QuestionCardProps) {
  const intl = useIntl();
  const asker = useAsker(props.question.itemId);
  const section = useRef<HTMLElement>(null);
  useAskedFocus(section);
  return (
    <FloatingCard
      ref={section}
      className={styles.card}
      aria-label={
        asker === undefined
          ? intl.formatMessage({ id: "conversation.question.cardAgent" })
          : intl.formatMessage({ id: "conversation.question.card" }, { name: asker.displayName })
      }
    >
      {/* motion: Changing in place */}
      <Presence contentKey={rowOf(props.question)} enterOnMount={false}>
        <QuestionCardBody {...props} />
      </Presence>
    </FloatingCard>
  );
}
