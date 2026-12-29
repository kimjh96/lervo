import type { ReactNode } from "react";
import { FormattedMessage } from "react-intl";
import { StatusDot, Text, TextButton } from "@lervo/ui";

import { useAgentStore } from "../../../agents";
import type { ChoiceQuestion, QuestionFate } from "../../model/question-fates";
import { SpanText } from "../SpanText/SpanText";
import { useQuestions } from "../questions-context";

/** The name of the agent that asked, or null in a conversation without agents. */
function useAskerName(itemId: string): string | null {
  const askerId = useQuestions().askerOf(itemId);
  return useAgentStore(
    (store) => store.agents.find((agent) => agent.agentId === askerId)?.displayName ?? null,
  );
}

/** What the line says for each fate, with the words that do not move. */
export function FateWords(props: { question: ChoiceQuestion; fate: QuestionFate }) {
  const { question, fate } = props;
  const { show, reveal } = useQuestions();
  const name = useAskerName(question.itemId);
  const count = question.choices.questions.length;
  switch (fate.kind) {
    case "waiting":
      return (
        <TextButton tone="quiet" onClick={() => show(question.itemId, "options")}>
          <StatusDot label={null} />
          <FormattedMessage id="conversation.question.waiting" values={{ count }} />
        </TextButton>
      );
    case "answered":
      return fate.late ? (
        <Text tone="tertiary">
          <FormattedMessage
            id="conversation.question.answeredLater"
            values={{
              after: <SpanText ms={fate.afterMs} />,
              link: (chunks: ReactNode) => (
                <TextButton tone="link" onClick={() => reveal(fate.answerId)}>
                  {chunks}
                </TextButton>
              ),
            }}
          />
        </Text>
      ) : (
        <Text tone="tertiary">
          <FormattedMessage id="conversation.question.answered" />
        </Text>
      );
    case "withdrawn":
      return (
        <Text tone="tertiary">
          <FormattedMessage
            id="conversation.question.withdrawn"
            values={{ count, name: name ?? <FormattedMessage id="conversation.question.agent" /> }}
          />
        </Text>
      );
    case "closed":
      return (
        <Text tone="tertiary">
          <FormattedMessage id="conversation.question.unanswered" values={{ count }} />
        </Text>
      );
    case "unknown":
      return (
        <Text tone="tertiary">
          <FormattedMessage id="conversation.question.asked" values={{ count }} />
        </Text>
      );
  }
}
