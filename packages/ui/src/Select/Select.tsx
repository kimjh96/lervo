import { ChevronDownIcon } from "../icons";
import styles from "./Select.module.css";

/**
 * A compact chooser drawn as a chip: a native select, so the platform's menu, keyboard, and
 * screen-reader behavior come with it. Use it inside a card's action bar; a form field that
 * needs a visible label is a different component. A `round` one takes the round end of the chips
 * beside it, as in the start card (composer mockup v6).
 */
export function Select(props: {
  label: string;
  value: string;
  /** A disabled option stays visible, so the user sees what exists but cannot be chosen. */
  options: readonly { value: string; text: string; disabled?: boolean }[];
  onChange: (value: string) => void;
  round?: boolean | undefined;
}) {
  return (
    <span className={styles.chip} data-round={props.round === true ? "" : undefined}>
      <select
        aria-label={props.label}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      >
        {props.options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.text}
          </option>
        ))}
      </select>
      <ChevronDownIcon size="sm" />
    </span>
  );
}
