import type { ReactNode } from "react";

import styles from "./RowLeading.module.css";

/**
 * The column a row's icon or mark sits in, centered and one width for every row, so the labels of
 * a list start at one edge whatever leads them (ADE craft rules, 5).
 */
export function RowLeading(props: { children: ReactNode }) {
  return <span className={styles.leading}>{props.children}</span>;
}
