import { Presence, Text } from "@lervo/ui";

import type { ChoiceQuestion } from "../../model/question-fates";
import { useQuestions } from "../questions-context";
import { FateWords } from "../FateWords/FateWords";

/**
 * Where an agent asked questions with choices (Lervo ADE sessions, "Questions"). The questions
 * themselves wait in the card above the reply card; the conversation keeps one line in their
 * place: "3 questions · Answer below" while they wait, which opens its asker's tab, and then what
 * became of them. A change crossfades in place.
 */
export function QuestionLine(props: { question: ChoiceQuestion }) {
  const fate = useQuestions().threads.fates.get(props.question.itemId) ?? {
    kind: "unknown" as const,
  };
  return (
    <Text as="div" type="meta">
      <Presence contentKey={fate.kind} enterOnMount={false}>
        <FateWords question={props.question} fate={fate} />
      </Presence>
    </Text>
  );
}
