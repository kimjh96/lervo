import type { ReactNode } from "react";

import type { Surface } from "../../features/start";
import styles from "./MainView.module.css";

/** One view of the main area: its surface, and over it the column of what it shows. */
export function MainView(props: { background: Surface["background"]; children: ReactNode }) {
  return (
    <div className={styles.view}>
      <div className={styles.surface} data-background={props.background} />
      <div className={styles.column}>{props.children}</div>
    </div>
  );
}
