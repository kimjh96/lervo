import { type ReactNode, type RefObject, useLayoutEffect, useRef } from "react";
import { motion } from "@lervo/design-tokens";
import { onItsWay, reducedMotion, startMotion, useItemSpace } from "@lervo/ui";

import styles from "./StackedMark.module.css";

/** One mark's place in the group, which opens as it arrives and closes as it leaves. */
export function StackedMark(props: {
  arrived: boolean;
  leaving: boolean;
  cut: boolean;
  children: ReactNode;
}) {
  const space = useItemSpace<HTMLSpanElement>(props.arrived, props.leaving, "inline");
  useCutMove(space, props.cut);
  return (
    <span
      ref={space}
      className={styles.mark}
      data-cut={props.cut ? "" : undefined}
      aria-hidden={props.leaving ? true : undefined}
    >
      {props.children}
    </span>
  );
}

/** The radius of a mark's cut as painted now, a running move included. */
const cutOf = (mark: Element) => getComputedStyle(mark).getPropertyValue("--mark-cut");

/**
 * Moves a mark's cut from where it is to where the stylesheet puts it, on the clock of the place
 * beside it: over `enter` as the next mark arrives or comes back, and over `leave` as the last one
 * after it leaves, on the fade easing, as `useItemSpace` moves that place. A CSS transition moved
 * it before, and a transition that turns back runs only as long as it had run, so a mark that came
 * back while it left had its cut open ahead of its place and its fade (pli_15a486e7). Nothing
 * moves on the first paint or under reduced motion.
 */
function useCutMove(mark: RefObject<HTMLElement | null>, cut: boolean) {
  const settled = useRef<string | null>(null);
  const move = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    const element = mark.current;
    if (element === null) return;
    const from = onItsWay(move.current) ? cutOf(element) : settled.current;
    move.current?.cancel();
    move.current = null;
    const to = cutOf(element);
    settled.current = to;
    if (from === null || from === to || reducedMotion() || typeof element.animate !== "function")
      return;
    move.current = startMotion(element, [{ "--mark-cut": from }, { "--mark-cut": to }], {
      duration: cut ? motion.enterMs : motion.leaveMs,
      easing: motion.fadeEasing,
    });
  }, [mark, cut]);
}
