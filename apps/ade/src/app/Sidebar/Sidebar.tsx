import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { motion } from "@lervo/design-tokens";
import { moveSpace } from "@lervo/ui";

import styles from "./Sidebar.module.css";

/**
 * Moves the sidebar's space when it folds or opens after the first frame (ADE motion, "Space"): it
 * opens over enter and closes over leave on the fade easing, as a disclosure does. The width it
 * opens to is the one it last had, measured while it showed.
 */
function useSidebarFold(folded: boolean) {
  const element = useRef<HTMLElement>(null);
  const shownWidth = useRef(0);
  const wasFolded = useRef(folded);
  useLayoutEffect(() => {
    const sidebar = element.current;
    if (sidebar === null) return;
    if (!folded) shownWidth.current = sidebar.getBoundingClientRect().width;
    if (wasFolded.current === folded) return;
    wasFolded.current = folded;
    moveSpace(sidebar, {
      axis: "inline",
      from: folded ? shownWidth.current : 0,
      to: folded ? 0 : shownWidth.current,
      duration: folded ? motion.leaveMs : motion.enterMs,
      hold: false,
    });
  }, [folded]);
  return element;
}

/**
 * The window's sidebar, which gives its space back while it is folded. One that folds before it
 * listed anything, as the first run opens, closes the same way over the main area, which is laid out
 * for the whole window, so the welcome never travels as it closes (ADE motion, "Launch"). What it
 * holds keeps the open width and its place while the edge moves over it.
 */
export function Sidebar(props: { folded: boolean; empty?: boolean; children?: ReactNode }) {
  const { folded, empty = false } = props;
  const sidebar = useSidebarFold(folded);
  const [opened, setOpened] = useState(!folded);
  if (!opened && !folded) setOpened(true);
  const over = folded && empty && opened;
  return (
    <nav
      ref={sidebar}
      className={styles.sidebar}
      data-folded={folded ? "" : undefined}
      data-over={over ? "" : undefined}
      // Nobody sees what a folded sidebar holds, so Tab never stops there.
      inert={folded}
    >
      <div className={styles.inside}>{props.children}</div>
    </nav>
  );
}
