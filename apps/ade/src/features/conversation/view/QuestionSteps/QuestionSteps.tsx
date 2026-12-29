import { CheckIcon, Chip } from "@lervo/ui";

import type { ChoiceQuestion } from "../../model/question-fates";
import { answerOf, type Draft, EMPTY_PICK } from "../../model/questions";
import { AgentLine } from "../AgentLine/AgentLine";
import type { InlineMark } from "../markdown";
import styles from "./QuestionSteps.module.css";

/** A question's header in its step is plain: it shows none of the agent's marks. */
const HEADER_MARKS: readonly InlineMark[] = [];

/**
 * Where the owner is among one agent's questions: each question's header, the shown one on a
 * quiet fill and each answered one with a check. Pressing one shows it.
 */
export function QuestionSteps(props: {
  question: ChoiceQuestion;
  draft: Draft;
  busy: boolean;
  onDraft: (draft: Draft) => void;
}) {
  const { questions } = props.question.choices;
  const { step } = props.draft;
  return (
    <div className={styles.steps}>
      {questions.map((each, index) => {
        const done =
          index !== step && answerOf(each, props.draft.picks.get(index) ?? EMPTY_PICK) !== null;
        return (
          <Chip
            // A question has no identity beyond its place in one immutable item.
            key={index}
            size="sm"
            current={index === step}
            done={done}
            disabled={props.busy}
            onClick={() => props.onDraft({ ...props.draft, step: index })}
          >
            {/* motion: Fixed parts */}
            {done ? <CheckIcon size="sm" /> : null}
            {each.header === "" ? (
              String(index + 1)
            ) : (
              <AgentLine text={each.header} marks={HEADER_MARKS} />
            )}
          </Chip>
        );
      })}
    </div>
  );
}
