import type { ReactNode } from "react";

import { ChevronDownIcon } from "../icons";

import styles from "./ChoiceField.module.css";

/**
 * A sheet's field that holds a choice rather than words: a boxed field's height, corner, fill, and
 * faint edge, as a `TextField` has, with the choice's words and an arrow at its end. It answers the
 * pointer and a press by steps of its fill and takes the focus ring inside its edge.
 */
interface Common {
  disabled?: boolean | undefined;
}

/**
 * A choice among a few known options, such as a role: a native select, so the platform's menu,
 * keyboard, and screen-reader behavior come with it. A sheet's visible label names it; a chip in a
 * card's action bar is a `Select`.
 */
export function SelectField(
  props: Common & {
    value: string;
    options: readonly { value: string; text: string }[];
    onChange: (value: string) => void;
    /** The accessible name, when no visible label, such as a sheet field's, wraps the field. */
    label?: string | undefined;
  },
) {
  return (
    <span className={styles.frame}>
      <select
        className={styles.field}
        aria-label={props.label}
        value={props.value}
        disabled={props.disabled}
        onChange={(event) => props.onChange(event.target.value)}
      >
        {props.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.text}
          </option>
        ))}
      </select>
      <ChevronDownIcon size="sm" />
    </span>
  );
}

/**
 * A choice the platform makes in its own panel, such as a folder: what is chosen, with its icon,
 * on a button that opens the panel. Its `title` shows the whole choice when the words are cut.
 */
export function ChooserField(
  props: Common & {
    icon?: ReactNode;
    title?: string | undefined;
    onChoose: () => void;
    children: ReactNode;
  },
) {
  return (
    <button
      type="button"
      className={styles.field}
      data-chooser=""
      title={props.title}
      disabled={props.disabled}
      onClick={props.onChoose}
    >
      {props.icon}
      <span className={styles.choice}>{props.children}</span>
      <ChevronDownIcon size="sm" />
    </button>
  );
}
