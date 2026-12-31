import { DisclosureOpen } from "../Disclosure";
import { DisclosureCaret } from "../DisclosureCaret";
import styles from "./FoldMark.module.css";

/**
 * The fold at the end of a row whose children it shows or hides, such as a conversation's
 * sub-conversations, for the pointer only: the row is the control, and its keys fold it, as the
 * arrow keys do in a macOS sidebar. So the fold is hidden from assistive technology and takes no
 * tab stop, and a press on it folds without reaching the row. It is the disclosure caret, quiet,
 * turning on the clock of the rows it shows (owner, 2026-11-29), and its target reaches the
 * smallest target size without making the row taller (ADE craft rules, 23).
 */
export function FoldMark(props: { open: boolean; onToggle: () => void }) {
  return (
    <span
      className={styles.fold}
      aria-hidden="true"
      onClick={(event) => {
        // The fold is the row's own; the rest of the row opens what it names.
        event.stopPropagation();
        props.onToggle();
      }}
    >
      <DisclosureOpen value={props.open}>
        <DisclosureCaret />
      </DisclosureOpen>
    </span>
  );
}
