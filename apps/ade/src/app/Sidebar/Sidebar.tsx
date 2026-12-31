import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { motion } from "@lervo/design-tokens";
import { movesItsSpace, moveSpace, sizeOf } from "@lervo/ui";

import styles from "./Sidebar.module.css";

/**
 * Moves the sidebar's space when it folds or opens after the first frame (ADE motion, "Space"): it
 * opens over enter and closes over leave on the fade easing, as a disclosure does. One that turns
 * around on the way goes on from the edge on screen. The width it is open at is read from what it
 * holds, which keeps that width while the edge moves and follows the window (`Sidebar.module.css`).
 */
function useSidebarFold(folded: boolean) {
  const element = useRef<HTMLElement>(null);
  const inside = useRef<HTMLDivElement>(null);
  const wasFolded = useRef(folded);
  const running = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const sidebar = element.current;
    if (sidebar === null || inside.current === null || wasFolded.current === folded) return;
    wasFolded.current = folded;
    const divider = Number.parseFloat(getComputedStyle(sidebar).borderInlineEndWidth) || 0;
    const open = sizeOf(inside.current, "inline") + divider;
    // The running move still applies here, so the size read is the one on screen.
    const from = movesItsSpace(sidebar) ? sizeOf(sidebar, "inline") : folded ? open : 0;
    running.current?.cancel();
    running.current = moveSpace(sidebar, {
      axis: "inline",
      from,
      to: folded ? 0 : open,
      duration: folded ? motion.leaveMs : motion.enterMs,
      hold: false,
    });
  }, [folded]);
  return { element, inside };
}

/**
 * The window's sidebar, which gives its space back while it is folded. One that folds before it
 * listed anything, as the first run opens, closes the same way over the main area, which is laid out
 * for the whole window, so the welcome never travels as it closes (ADE motion, "Launch"). What it
 * holds keeps the open width and its place while the edge moves over it.
 */
export function Sidebar(props: { folded: boolean; empty?: boolean; children?: ReactNode }) {
  const { folded, empty = false } = props;
  const { element, inside } = useSidebarFold(folded);
  const [opened, setOpened] = useState(!folded);
  if (!opened && !folded) setOpened(true);
  const over = folded && empty && opened;
  return (
    <nav
      ref={element}
      className={styles.sidebar}
      data-folded={folded ? "" : undefined}
      data-over={over ? "" : undefined}
      // Nobody sees what a folded sidebar holds, so Tab never stops there.
      inert={folded}
    >
      <div ref={inside} className={styles.inside}>
        {props.children}
      </div>
    </nav>
  );
}
