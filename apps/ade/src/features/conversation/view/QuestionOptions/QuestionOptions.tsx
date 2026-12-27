import type { Choices } from "@lervo/session-host-contract";
import { useIntl } from "react-intl";
import { OptionList } from "@lervo/ui";

import { chose, choseOther, type Pick } from "../../model/questions";
import { AgentLine } from "../AgentLine/AgentLine";
import type { InlineMark } from "../markdown";

type Question = Choices["questions"][number];

// What each line of the card shows of the agent's Markdown (Lervo ADE sessions, "Questions").
// A label is plain but for code, so bold never competes with the selected
// state. A description keeps its emphasis. A link shows as its text: the option is one target.
const LABEL_MARKS: readonly InlineMark[] = ["code"];
const DESCRIPTION_MARKS: readonly InlineMark[] = ["strong", "em", "del", "code"];

/** One question's options, then the owner's own words; the chosen ones are marked. */
export function QuestionOptions(props: {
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
        label: <AgentLine text={option.label} marks={LABEL_MARKS} />,
        ...(option.description === ""
          ? {}
          : { description: <AgentLine text={option.description} marks={DESCRIPTION_MARKS} /> }),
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
