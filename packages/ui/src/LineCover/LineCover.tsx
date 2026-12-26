import type { Ref } from "react";

import styles from "./LineCover.module.css";

/**
 * The press of a line whose parts must keep their places whether or not the line opens, such as a
 * status line that moves its words. It lies over the line, its nearest positioned holder, instead
 * of holding the line's parts as `LineButton` does, so it takes the line's words as its `label`.
 */
export function LineCover({
  label,
  expanded,
  controls,
  onClick,
  ref,
}: {
  /** The accessible name: what the line says and what pressing it does. */
  label: string;
  /** Whether what the line opens is open. */
  expanded: boolean;
  /** The ID of what it opens. */
  controls: string;
  onClick: () => void;
  ref?: Ref<HTMLButtonElement> | undefined;
}) {
  return (
    <button
      ref={ref}
      type="button"
      className={styles.cover}
      aria-expanded={expanded}
      aria-controls={controls}
      aria-label={label}
      onClick={onClick}
    />
  );
}
