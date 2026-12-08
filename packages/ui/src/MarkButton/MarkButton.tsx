import type { MouseEvent, ReactNode } from "react";

import styles from "./MarkButton.module.css";

/**
 * A project's or an agent's mark that changes its image when pressed, such as at the head of an
 * agent's profile. The mark, `children`, is the whole button: no fill or edge is added around it,
 * a press darkens it a step as a pressed photo does, and the keyboard's focus rings it. `onClick`
 * receives the press, so the place that holds it can hang a menu from it and tell a key's press,
 * which has no pointer detail.
 */
export function MarkButton(props: {
  /** The accessible name, which says what pressing it does, such as "Change Mira's image". */
  label: string;
  children: ReactNode;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      type="button"
      className={styles.button}
      aria-label={props.label}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}
