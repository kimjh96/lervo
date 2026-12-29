import type { ReactNode } from "react";

import styles from "./SweepingWords.module.css";

/**
 * Words with the working line's sweep, for a line built of its own parts, such as the
 * conversation's status line, so no stylesheet outside the design system composes its class.
 */
export function SweepingWords(props: { children: ReactNode }) {
  return <span className={styles.label}>{props.children}</span>;
}
