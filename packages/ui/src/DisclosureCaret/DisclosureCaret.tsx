import { ChevronDownIcon } from "../icons";
import styles from "./DisclosureCaret.module.css";

/**
 * The caret of something that opens and closes in place, such as a tool line's details or a
 * conversation's sub-conversations. It turns on the clock of what it opens: over `enter` as the
 * space opens and the content fades in, and over `leave` as they close, on the fade easing, so the
 * caret, the space, and the content end in one frame (ADE motion, "Disclosure"). The view places
 * it; it is hidden from assistive technology, since the line that opens carries `aria-expanded`.
 */
export function DisclosureCaret(props: {
  open: boolean;
  /**
   * Where it points while closed. `end`: toward the line's end, turning down to what opens under
   * it, as a tool line's caret does. `down`: down, turning up, as a list that drops from its
   * control or a notice that opens above its line does.
   */
  closed: "end" | "down";
}) {
  return (
    <span
      className={styles.caret}
      data-closed={props.closed}
      data-open={props.open ? "" : undefined}
      aria-hidden="true"
    >
      <ChevronDownIcon size="sm" />
    </span>
  );
}
