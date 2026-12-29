import type { ReactNode } from "react";

import styles from "./ProfileChoices.module.css";

/** The menus of one section of an agent's profile, such as its model and effort, on one line. */
export function ProfileChoices(props: { children: ReactNode }) {
  return <div className={styles.choices}>{props.children}</div>;
}
