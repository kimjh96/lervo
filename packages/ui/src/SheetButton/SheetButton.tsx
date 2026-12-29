import type { ReactNode } from "react";

import styles from "./SheetButton.module.css";

/**
 * One of the sheet's actions: the primary, which does what the sheet is for, or a secondary, such
 * as Cancel. Both share the fields' height and corner and differ only in fill (ADE craft rules, 6).
 * An action `apart` from saving, such as removing, sits at the row's start.
 */
export function SheetButton(props: {
  variant: "primary" | "secondary";
  onClick: () => void;
  children: ReactNode;
  disabled?: boolean | undefined;
  apart?: boolean | undefined;
}) {
  return (
    <button
      type="button"
      className={props.variant === "primary" ? styles.primary : styles.secondary}
      data-apart={props.apart === true ? "" : undefined}
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}
