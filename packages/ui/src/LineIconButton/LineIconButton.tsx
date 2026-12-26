import type { ReactNode, Ref } from "react";

import styles from "./LineIconButton.module.css";

/**
 * One quiet icon at the end of a line of meta text that opens what it points to, such as where a
 * message from elsewhere came from (ADE design patterns, "Messages from elsewhere"). It sits in a
 * round target in the tertiary text color, which takes the quiet fill under the pointer and while
 * what it opens is open, `expanded`, and steps it on a press. The line keeps its height, and its
 * hit area still reaches the smallest target. The place that holds it hangs what it opens from
 * `ref` and names it with `controls`.
 */
export function LineIconButton({
  ref,
  ...props
}: {
  ref?: Ref<HTMLButtonElement> | undefined;
  /** The accessible name, which says in one sentence what the icon stands for. */
  label: string;
  icon: ReactNode;
  expanded: boolean;
  controls?: string | undefined;
  onClick: () => void;
}) {
  return (
    <button
      ref={ref}
      type="button"
      className={styles.button}
      aria-label={props.label}
      aria-expanded={props.expanded}
      aria-controls={props.controls}
      onClick={props.onClick}
    >
      {props.icon}
    </button>
  );
}
