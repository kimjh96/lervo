import { CheckIcon } from "../icons";
import styles from "./ChoiceMark.module.css";

/** A radio's ring, filled to a dot once chosen, or a checkbox's square, filled with a check. */
export function ChoiceMark(props: { multi: boolean; checked: boolean }) {
  return (
    <span className={styles.mark} data-multi={props.multi ? "" : undefined} aria-hidden="true">
      {/* motion: Hover and press on controls */}
      {props.multi && props.checked ? <CheckIcon size="sm" /> : null}
    </span>
  );
}
