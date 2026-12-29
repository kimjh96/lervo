import type { ReactNode } from "react";

import styles from "./SheetHeading.module.css";

/** The sheet's heading: what it does, and one line on what follows. */
export function SheetHeading(props: { id: string; title: ReactNode; subtitle: ReactNode }) {
  return (
    <div className={styles.heading}>
      <h2 id={props.id} className={styles.title}>
        {props.title}
      </h2>
      <p className={styles.subtitle}>{props.subtitle}</p>
    </div>
  );
}
