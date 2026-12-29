import type { ReactNode } from "react";

import styles from "./SheetActions.module.css";

/** The sheet's row of actions, at its end: Cancel, then the one primary action last. */
export function SheetActions(props: { children: ReactNode }) {
  return <div className={styles.actions}>{props.children}</div>;
}
