import type { PointerEventHandler, ReactNode, Ref } from "react";

import styles from "./Mention.module.css";

/**
 * A team agent's @Name in running text that opens a popover about it: a tinted pill that wraps
 * with the line. `backed` is the link's tint, for a name a work record backs; `unsent` is the
 * failed color's, for a name that called nobody (Mira, 2026-12-03). Under the pointer, while held,
 * and while its popover is open the tint deepens, which keeps the words at 4.5:1 or more.
 *
 * A `quiet` one takes no room: the fill without the pill's padding or weight, for a name found
 * after its text was painted, so that no word around it moves.
 *
 * It is a button in the text: a press, Return, or Space calls `onPress`, and the place that holds
 * it opens and closes the popover, hangs it from `ref`, and reports it through `expanded`.
 * `className` adds a place's own shape, as a next step's pill that keeps one line.
 */
export function Mention({
  ref,
  ...props
}: {
  ref?: Ref<HTMLSpanElement> | undefined;
  tone: "backed" | "unsent";
  quiet?: boolean | undefined;
  children: ReactNode;
  /** The accessible name, when the words alone do not say what pressing it shows. */
  label?: string | undefined;
  expanded: boolean;
  /** The popover that describes it while it is open. */
  describedBy?: string | undefined;
  className?: string | undefined;
  onPress: () => void;
  onPointerEnter?: PointerEventHandler<HTMLSpanElement> | undefined;
  onPointerLeave?: PointerEventHandler<HTMLSpanElement> | undefined;
}) {
  return (
    <span
      ref={ref}
      role="button"
      tabIndex={0}
      className={[styles.mention, props.className].filter(Boolean).join(" ")}
      data-unsent={props.tone === "unsent" ? "" : undefined}
      data-quiet={props.quiet === true ? "" : undefined}
      aria-expanded={props.expanded}
      aria-label={props.label}
      aria-describedby={props.describedBy}
      onClick={props.onPress}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        props.onPress();
      }}
      onPointerEnter={props.onPointerEnter}
      onPointerLeave={props.onPointerLeave}
    >
      {props.children}
    </span>
  );
}
