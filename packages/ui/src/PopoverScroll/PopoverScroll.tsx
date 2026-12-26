import type { ReactNode } from "react";

import { useScrollFocus } from "../scroll";
import styles from "./PopoverScroll.module.css";

/**
 * The lists a `Popover` holds, which scroll inside its glass when they are longer than an overlay
 * may be. While they hide something they join the focus order, so the keys scroll them
 * (`useScrollFocus`).
 */
export function PopoverScroll(props: { children: ReactNode }) {
  const scrolls = useScrollFocus<HTMLDivElement>();
  return (
    <div ref={scrolls} className={styles.scroll}>
      {props.children}
    </div>
  );
}
