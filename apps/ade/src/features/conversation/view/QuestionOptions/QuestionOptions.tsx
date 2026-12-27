import type { Choices } from "@lervo/session-host-contract";
import type { ReactNode } from "react";
import { useIntl } from "react-intl";
import { OptionList } from "@lervo/ui";

import { chose, choseOther, type Pick } from "../../model/questions";
import { AgentLine } from "../agent-text";
import type { InlineMark } from "../markdown";

type Question = Choices["questions"][number];

/** One line of the agent's text with the marks its place shows; the rest shows without symbols. */
type Line = (text: string, marks: readonly InlineMark[]) => ReactNode;

export const line: Line = (text, marks) => <AgentLine text={text} marks={marks} />;

// What each line of the card shows of the agent's Markdown (Lervo ADE sessions, "Questions").
// A header is plain. A label is plain but for code, so bold never competes with the selected
// state. A description keeps its emphasis. A link shows as its text: the option is one target.
export const HEADER_MARKS: readonly InlineMark[] = [];
const LABEL_MARKS: readonly InlineMark[] = ["code"];
const DESCRIPTION_MARKS: readonly InlineMark[] = ["strong", "em", "del", "code"];

/** One question's options, then the owner's own words; the chosen ones are marked. */
export function Options(props: {
  question: Question;
  namedBy: string;
  pick: Pick;
  sending: boolean;
  onPick: (pick: Pick) => void;
  onEnter: () => void;
}) {
  const intl = useIntl();
  const { question, pick } = props;
  const multi = question.multiSelect;
  return (
    <OptionList
      multi={multi}
      labelledBy={props.namedBy}
      disabled={props.sending}
      options={question.options.map((option) => ({
        key: option.label,
        label: line(option.label, LABEL_MARKS),
        ...(option.description === ""
          ? {}
          : { description: line(option.description, DESCRIPTION_MARKS) }),
        checked: pick.labels.includes(option.label),
      }))}
      onPick={(label) => props.onPick(chose(pick, label, multi))}
      other={{
        checked: pick.other,
        choiceLabel: intl.formatMessage({ id: "conversation.question.otherChoice" }),
        fieldLabel: intl.formatMessage({ id: "conversation.question.otherWords" }),
        placeholder: intl.formatMessage({ id: "conversation.question.other" }),
        value: pick.words,
        onPick: () => props.onPick(choseOther(pick, multi)),
        onChange: (words) => props.onPick(choseOther(pick, multi, words)),
        onEnter: props.onEnter,
      }}
    />
  );
}
