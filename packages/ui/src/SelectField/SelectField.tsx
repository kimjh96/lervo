import { choiceFieldStyles } from "../choice-field";
import { ChevronDownIcon } from "../icons";
import styles from "./SelectField.module.css";

/**
 * A choice among a few known options, such as a role: a native select, so the platform's menu,
 * keyboard, and screen-reader behavior come with it. A sheet's visible label names it; a chip in a
 * card's action bar is a `Select`.
 */
export function SelectField(props: {
  disabled?: boolean | undefined;
  value: string;
  options: readonly { value: string; text: string }[];
  onChange: (value: string) => void;
  /** The accessible name, when no visible label, such as a sheet field's, wraps the field. */
  label?: string | undefined;
}) {
  return (
    <span className={styles.frame}>
      <select
        className={choiceFieldStyles.field}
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
