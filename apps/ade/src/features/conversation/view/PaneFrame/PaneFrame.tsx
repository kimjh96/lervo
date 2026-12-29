import type { ReactNode } from "react";

import styles from "./PaneFrame.module.css";

/** The conversation's cell in its view: all it holds lies in one place, each over the one before. */
export function PaneFrame(props: { children: ReactNode }) {
  return <div className={styles.pane}>{props.children}</div>;
}
