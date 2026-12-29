import type { ReactNode } from "react";
import { FormattedMessage } from "react-intl";
import { StatusDot, Text, TextButton } from "@lervo/ui";

import { useAgentStore } from "../../../agents";
import type { ChoiceQuestion, QuestionFate } from "../../model/question-fates";
import { SpanText } from "../SpanText";
import { useRowQuestion } from "../questions-context";

/** The name of the agent that asked, or null in a conversation without agents. */
function useAskerName(askerId: string | null): string | null {
  return useAgentStore(
    (store) => store.agents.find((agent) => agent.agentId === askerId)?.displayName ?? null,
  );
}

/** What the line says for each fate, with the words that do not move. */
export function FateWords(props: { question: ChoiceQuestion; fate: QuestionFate }) {
  const { question, fate } = props;
  const row = useRowQuestion();
  const name = useAskerName(row?.askerId ?? null);
  const count = question.choices.questions.length;
  switch (fate.kind) {
    case "waiting":
      return (
        <TextButton tone="quiet" onClick={() => row?.show(question.itemId, "options")}>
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
                <TextButton tone="link" onClick={() => row?.reveal(fate.answerId)}>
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
