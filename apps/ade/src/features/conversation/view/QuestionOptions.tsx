import type { Choices } from "@lervo/session-host-contract";
import type { KeyboardEvent, ReactNode } from "react";
import { useIntl } from "react-intl";

import { CheckIcon } from "../../../ui/icons";
import { chose, choseOther, type Pick } from "../model/questions";
import { AgentLine } from "./agent-text";
import type { InlineMark } from "./markdown";
import styles from "./QuestionCard.module.css";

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

/** Moves the focus between a question's options with the arrow keys, as a radio group does. */
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
  if (step === 0) return;
  const options = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-option]")];
  const at = options.findIndex((option) => option === document.activeElement);
  if (at === -1) return;
  const next = options[(at + step + options.length) % options.length];
  if (next === undefined) return;
  event.preventDefault();
  next.focus();
}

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
  const role = multi ? "checkbox" : "radio";
  // The group takes Tab once, at its chosen or first option, as a select does.
  const chosenAt = question.options.findIndex((option) => pick.labels.includes(option.label));
  const focusable = chosenAt === -1 ? (pick.other ? question.options.length : 0) : chosenAt;
  return (
    <div
      role={multi ? "group" : "radiogroup"}
      aria-labelledby={props.namedBy}
      className={styles.options}
      onKeyDown={moveFocus}
    >
      {question.options.map((option, index) => {
        const checked = pick.labels.includes(option.label);
        return (
          <button
            key={option.label}
            type="button"
            role={role}
            aria-checked={checked}
            data-option=""
            tabIndex={index === focusable ? 0 : -1}
            className={styles.option}
            disabled={props.sending}
            onClick={() => props.onPick(chose(pick, option.label, multi))}
          >
            <span className={styles.mark} data-multi={multi ? "" : undefined} aria-hidden="true">
              {/* motion: Hover and press on controls */}
              {multi && checked ? <CheckIcon size="sm" /> : null}
            </span>
            <span className={styles.text}>
              <span className={styles.label}>{line(option.label, LABEL_MARKS)}</span>
              {/* motion: Fixed parts */}
              {option.description === "" ? null : (
                <span className={styles.description}>
                  {line(option.description, DESCRIPTION_MARKS)}
                </span>
              )}
            </span>
          </button>
        );
      })}
      <div className={styles.other} data-checked={pick.other ? "" : undefined}>
        <button
          type="button"
          role={role}
          aria-checked={pick.other}
          aria-label={intl.formatMessage({ id: "conversation.question.otherChoice" })}
          data-option=""
          tabIndex={focusable === question.options.length ? 0 : -1}
          className={styles.otherChoice}
          disabled={props.sending}
          onClick={() => props.onPick(choseOther(pick, multi))}
        >
          <span className={styles.mark} data-multi={multi ? "" : undefined} aria-hidden="true">
            {/* motion: Hover and press on controls */}
            {multi && pick.other ? <CheckIcon size="sm" /> : null}
          </span>
        </button>
        <input
          className={styles.field}
          aria-label={intl.formatMessage({ id: "conversation.question.otherWords" })}
          placeholder={intl.formatMessage({ id: "conversation.question.other" })}
          value={pick.words}
          disabled={props.sending}
          onChange={(event) => props.onPick(choseOther(pick, multi, event.target.value))}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
            event.preventDefault();
            props.onEnter();
          }}
        />
      </div>
    </div>
  );
}
