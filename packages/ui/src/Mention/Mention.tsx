import type { PointerEventHandler, ReactNode, Ref } from "react";

import styles from "./Mention.module.css";

/** A name that opens nothing: words in the same pill, not a control. */
type Name = { tone: "named"; ref?: undefined };

/** A name that opens a popover about it. */
type Opener = {
  ref?: Ref<HTMLSpanElement> | undefined;
  tone: "backed" | "unsent";
  /** The accessible name, when the words alone do not say what pressing it shows. */
  label?: string | undefined;
  expanded: boolean;
  /** The popover that describes it while it is open. */
  describedBy?: string | undefined;
  className?: string | undefined;
  onPress: () => void;
  onPointerEnter?: PointerEventHandler<HTMLSpanElement> | undefined;
  onPointerLeave?: PointerEventHandler<HTMLSpanElement> | undefined;
};

/**
 * A team agent's @Name in running text: a filled pill that wraps with the line, in the link color on
 * a neutral fill. `named` is words alone. `backed`, for a name a work record backs, and `unsent`, for
 * a name that called nobody, in the failed color with a dotted line under it, open a popover about it.
 * Under the pointer, while held, and while its popover is open the fill steps up, which keeps the
 * words at 4.5:1 or more.
 *
 * A `quiet` one takes no room: the fill without the pill's room or weight, for a name found after
 * its text was painted, so that no word around it moves, and for one in a field, whose own letters
 * it stands under.
 *
 * One that opens is a button in the text: a press, Return, or Space calls `onPress`, and the place that holds
 * it opens and closes the popover, hangs it from `ref`, and reports it through `expanded`.
 * `className` adds a place's own shape, as a next step's pill that keeps one line.
 */
export function Mention({
  ref,
  ...props
}: { quiet?: boolean | undefined; children: ReactNode } & (Name | Opener)) {
  const quiet = props.quiet === true ? "" : undefined;
  if (props.tone === "named")
    return (
      <span className={styles.mention} data-quiet={quiet}>
        {props.children}
      </span>
    );
  return (
    <span
      ref={ref}
      role="button"
      tabIndex={0}
      className={[styles.mention, styles.opens, props.className].filter(Boolean).join(" ")}
      data-unsent={props.tone === "unsent" ? "" : undefined}
      data-quiet={quiet}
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
