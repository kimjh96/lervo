import type { ReactNode } from "react";

import styles from "./MainColumn.module.css";

/** The window's column beside the sidebar, which holds the main area's view. */
export function MainColumn(props: { children: ReactNode }) {
  return <main className={styles.content}>{props.children}</main>;
}
