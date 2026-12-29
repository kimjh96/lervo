import type { ReactNode } from "react";
import { useScrollFocus } from "@lervo/ui";

import styles from "./ScrollingView.module.css";

/** A view taller than the window, which scrolls on its own and by keyboard while it overflows. */
export function ScrollingView(props: { children: ReactNode }) {
  const scrolls = useScrollFocus<HTMLDivElement>();
  return (
    <div ref={scrolls} className={styles.scroll}>
      {props.children}
    </div>
  );
}
