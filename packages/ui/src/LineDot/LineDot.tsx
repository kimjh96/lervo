import { motion } from "@lervo/design-tokens";

import styles from "./LineDot.module.css";
import { type StatusTone, useStrength } from "../motion";

/**
 * The dot that starts a status line and says its state by color and strength: blue and breathing
 * while work runs, and amber and still while something waits on the person. With `none`, no work
 * runs and nothing waits on the person: the dot fades out and keeps its place, so the words beside
 * it never move. A change of state crosses over. The words beside it say the same, so assistive
 * technology passes over it.
 */
export function LineDot(props: { tone: StatusTone | "none" }) {
  const dot = useStrength<HTMLSpanElement>(
    props.tone === "none" ? null : props.tone,
    motion.changeMs,
  );
  return <span ref={dot} className={styles.dot} data-tone={props.tone} aria-hidden="true" />;
}
