import type { KeyboardEvent, MouseEvent, ReactNode } from "react";

import styles from "./Chip.module.css";

/**
 * A round-ended control for one of a few things, such as an asker's tab, a question's step, or the
 * participants a menu chooses: quiet words until the pointer is over it, and the quiet fill while
 * it is the shown one.
 */
export function Chip(props: {
  /** `md` holds a mark and a name; `sm` holds a step's few words. */
  size: "sm" | "md";
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
  /** One tab of a tab list, which moves with the arrow keys through `onKeyDown`. */
  role?: "tab" | undefined;
  /** The shown tab. */
  selected?: boolean | undefined;
  /** The shown step of several. */
  current?: boolean | undefined;
  /** A step already answered: its words read secondary beside an accent check. */
  done?: boolean | undefined;
  /** Set on a chip that opens a menu, which takes the selection fill while it is open. */
  expanded?: boolean | undefined;
  /** Leads with a mark, which sits centered in the chip's round end. */
  leadingMark?: boolean | undefined;
  /** Ends with an icon, such as a menu chip's chevron, whose own room pads the far end. */
  trailingIcon?: boolean | undefined;
  /** The accessible name when the words alone do not say what the chip does. */
  label?: string | undefined;
  tabIndex?: number | undefined;
  disabled?: boolean | undefined;
  onKeyDown?: ((event: KeyboardEvent<HTMLButtonElement>) => void) | undefined;
}) {
  return (
    <button
      type="button"
      className={styles.chip}
      data-size={props.size}
      data-on={props.selected === true || props.current === true ? "" : undefined}
      data-done={props.done === true ? "" : undefined}
      data-leading-mark={props.leadingMark === true ? "" : undefined}
      data-trailing-icon={props.trailingIcon === true ? "" : undefined}
      role={props.role}
      aria-selected={props.role === "tab" ? props.selected === true : undefined}
      aria-current={props.current === true ? "step" : undefined}
      aria-expanded={props.expanded}
      aria-label={props.label}
      tabIndex={props.tabIndex}
      disabled={props.disabled}
      onClick={props.onClick}
      onKeyDown={props.onKeyDown}
    >
      {props.children}
    </button>
  );
}
