import type { ReactNode } from "react";
import { useScrollFocus } from "@lervo/ui";

import styles from "./TableFrame.module.css";

/** A wide table's frame, which scrolls sideways and is reachable by keyboard while it overflows. */
export function TableFrame(props: { children: ReactNode }) {
  const scrolls = useScrollFocus<HTMLDivElement>();
  return (
    <div ref={scrolls} className={styles.tableFrame}>
      {props.children}
    </div>
  );
}
