import type { KeyboardEvent, ReactNode } from "react";

import { CheckIcon } from "../icons";
import { TextField } from "../TextField";
import styles from "./OptionList.module.css";

/** One choice in an option list: its words, an optional line under them, and whether it is chosen. */
export interface OptionItem {
  readonly key: string;
  readonly label: ReactNode;
  readonly description?: ReactNode;
  readonly checked: boolean;
}

/** The person's own words as a last choice: a mark that chooses it, then a field to write them. */
export interface OptionOther {
  readonly checked: boolean;
  /** The mark's accessible name, as "Other". */
  readonly choiceLabel: string;
  /** The field's accessible name and the words it shows while empty. */
  readonly fieldLabel: string;
  readonly placeholder: string;
  readonly value: string;
  readonly onPick: () => void;
  readonly onChange: (words: string) => void;
  readonly onEnter: () => void;
}

/**
 * A question's choices, one or many (Lervo ADE sessions, "Questions"): lines, not boxes, each a
 * radio's ring or a checkbox's square before its words, with the person's own words as an optional
 * last line. The pointer fills a line, a press keeps that fill, and a chosen line keeps the selected
 * fill. The list takes Tab once, at its chosen or first line, and the arrow keys move between
 * lines, as a radio group does. Each line carries `data-option`, so what holds the list can move
 * the focus back to the line that takes Tab.
 */
export function OptionList(props: {
  multi: boolean;
  /** The id of the question the list answers, which names it. */
  labelledBy: string;
  options: readonly OptionItem[];
  other?: OptionOther;
  disabled?: boolean;
  onPick: (key: string) => void;
}) {
  const { multi, options, other } = props;
  const role = multi ? "checkbox" : "radio";
  const chosenAt = options.findIndex((option) => option.checked);
  const tabAt = chosenAt === -1 ? (other?.checked === true ? options.length : 0) : chosenAt;
  return (
    <div
      role={multi ? "group" : "radiogroup"}
      aria-labelledby={props.labelledBy}
      className={styles.list}
      onKeyDown={moveFocus}
    >
      {options.map((option, index) => (
        <button
          key={option.key}
          type="button"
          role={role}
          aria-checked={option.checked}
          data-option=""
          tabIndex={index === tabAt ? 0 : -1}
          className={styles.option}
          disabled={props.disabled}
          onClick={() => props.onPick(option.key)}
        >
          <ChoiceMark multi={multi} checked={option.checked} />
          <span className={styles.text}>
            <span className={styles.label}>{option.label}</span>
            {/* motion: Fixed parts */}
            {option.description === undefined ? null : (
              <span className={styles.description}>{option.description}</span>
            )}
          </span>
        </button>
      ))}
      {/* motion: Fixed parts */}
      {other === undefined ? null : (
        <div className={styles.other} data-checked={other.checked ? "" : undefined}>
          <button
            type="button"
            role={role}
            aria-checked={other.checked}
            aria-label={other.choiceLabel}
            data-option=""
            tabIndex={tabAt === options.length ? 0 : -1}
            className={styles.otherChoice}
            disabled={props.disabled}
            onClick={other.onPick}
          >
            <ChoiceMark multi={multi} checked={other.checked} />
          </button>
          <TextField
            look="bare"
            label={other.fieldLabel}
            placeholder={other.placeholder}
            value={other.value}
            disabled={props.disabled ?? false}
            onChange={other.onChange}
            onEnter={other.onEnter}
          />
        </div>
      )}
    </div>
  );
}

/** A radio's ring, filled to a dot once chosen, or a checkbox's square, filled with a check. */
function ChoiceMark(props: { multi: boolean; checked: boolean }) {
  return (
    <span className={styles.mark} data-multi={props.multi ? "" : undefined} aria-hidden="true">
      {/* motion: Hover and press on controls */}
      {props.multi && props.checked ? <CheckIcon size="sm" /> : null}
    </span>
  );
}

/** Moves the focus between a list's lines with the arrow keys, as a radio group does. */
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
  if (step === 0) return;
  const lines = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-option]")];
  const at = lines.findIndex((line) => line === document.activeElement);
  if (at === -1) return;
  const next = lines[(at + step + lines.length) % lines.length];
  if (next === undefined) return;
  event.preventDefault();
  next.focus();
}
