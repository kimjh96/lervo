import { ChevronDownIcon } from "../icons";
import styles from "./DisclosureCaret.module.css";

/**
 * How a caret turns, named as where it points while closed, then while open.
 * `end-down`: toward the line's end, turning down to what opens under it, as a sidebar fold does.
 * `end-up`: toward the line's end, turning up to what opens above it, as a conversation line
 * whose details open above it so the line stays where it was pressed.
 * `down-up`: down, turning up, as a list that drops from its control does.
 */
type DisclosureTurn = "end-down" | "end-up" | "down-up";

/**
 * The caret of something that opens and closes in place, such as a tool line's details or a
 * conversation's sub-conversations. It turns on the clock of what it opens: over `enter` as the
 * space opens and the content fades in, and over `leave` as they close, on the fade easing, so the
 * caret, the space, and the content end in one frame (ADE motion, "Disclosure"). The view places
 * it; it is hidden from assistive technology, since the line that opens carries `aria-expanded`.
 */
export function DisclosureCaret(props: { open: boolean; turn: DisclosureTurn }) {
  return (
    <span
      className={styles.caret}
      data-turn={props.turn}
      data-open={props.open ? "" : undefined}
      aria-hidden="true"
    >
      <ChevronDownIcon size="sm" />
    </span>
  );
}
