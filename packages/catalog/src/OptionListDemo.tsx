// The demo of a question's options: one choice or many, with the person's own words last, and the
// list while the answer is sending (Lervo ADE sessions, "Questions").
import { useId, useState } from "react";
import { OptionList } from "@lervo/ui";

const OPTIONS = [
  { key: "rebase", label: "Rebase onto main", description: "Keeps one line of history." },
  { key: "merge", label: "Merge main in", description: "" },
  { key: "wait", label: "Wait for the review", description: "Nothing moves until it lands." },
];

export function OptionListDemo(props: { multi?: boolean; sending?: boolean }) {
  const multi = props.multi === true;
  const question = useId();
  const [labels, setLabels] = useState<readonly string[]>(multi ? ["rebase", "wait"] : ["merge"]);
  const [other, setOther] = useState(false);
  const [words, setWords] = useState("");
  const pick = (key: string) => {
    if (!multi) {
      setLabels([key]);
      setOther(false);
      return;
    }
    setLabels(labels.includes(key) ? labels.filter((label) => label !== key) : [...labels, key]);
  };
  const pickOther = (next: boolean) => {
    setOther(next);
    if (!multi && next) setLabels([]);
  };
  return (
    <div style={{ width: "var(--layout-panel-width)" }}>
      <p id={question} style={{ margin: "0 0 var(--space-8)" }}>
        How should this branch catch up?
      </p>
      <OptionList
        multi={multi}
        labelledBy={question}
        disabled={props.sending === true}
        options={OPTIONS.map((option) => ({
          key: option.key,
          label: option.label,
          ...(option.description === "" ? {} : { description: option.description }),
          checked: labels.includes(option.key),
        }))}
        onPick={pick}
        other={{
          checked: other,
          choiceLabel: "Other",
          fieldLabel: "Your own answer",
          placeholder: "Other",
          value: words,
          onPick: () => pickOther(multi ? !other : true),
          // Writing chooses the line, as the question card does.
          onChange: (next) => {
            setWords(next);
            if (next !== "") pickOther(true);
          },
          onEnter: () => undefined,
        }}
      />
    </div>
  );
}
