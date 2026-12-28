import { useId } from "react";

import type { ChoiceQuestion } from "../../model/question-fates";
import { type Draft, EMPTY_PICK } from "../../model/questions";
import { QuestionText } from "../QuestionText/QuestionText";
import { QuestionOptions } from "../QuestionOptions/QuestionOptions";
import styles from "./QuestionStep.module.css";

const text = (words: string) => <QuestionText text={words} />;

/** The question the card shows: its text and its options. */
export function QuestionStep(props: {
  question: ChoiceQuestion;
  draft: Draft;
  sending: boolean;
  onDraft: (draft: Draft) => void;
  onEnter: () => void;
}) {
  const id = useId();
  const { questions } = props.question.choices;
  const { step } = props.draft;
  const question = questions[step];
  if (question === undefined) return null;
  const pick = props.draft.picks.get(step) ?? EMPTY_PICK;
  return (
    <div className={styles.step}>
      <div id={id} className={styles.asked}>
        {text(question.question)}
      </div>
      <QuestionOptions
        question={question}
        namedBy={id}
        pick={pick}
        sending={props.sending}
        onPick={(next) => {
          const picks = new Map(props.draft.picks);
          picks.set(step, next);
          props.onDraft({ ...props.draft, picks });
        }}
        onEnter={props.onEnter}
      />
    </div>
  );
}
