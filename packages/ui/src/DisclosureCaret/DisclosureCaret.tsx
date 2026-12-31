import { useDisclosureOpen } from "../Disclosure";
import { ChevronDownIcon } from "../icons";
import styles from "./DisclosureCaret.module.css";

/**
 * The caret of a `Disclosure`: toward the line's end while closed, turning down to what opens under
 * it. It takes whether it is open from the disclosure around it, so it cannot disagree with the
 * space, and turns on the same clock: over `enter` as the space opens and the content fades in, and
 * over `leave` as they close, on the fade easing (ADE motion, "Disclosure"). The view places it; it
 * is hidden from assistive technology, since the line that opens carries `aria-expanded`.
 */
export function DisclosureCaret() {
  return (
    <span
      className={styles.caret}
      data-disclosure-caret=""
      data-open={useDisclosureOpen() ? "" : undefined}
      aria-hidden="true"
    >
      <ChevronDownIcon size="sm" />
    </span>
  );
}
