import type { KeyboardEvent, ReactNode } from "react";

import styles from "./ToolSummaryRow.module.css";

/**
 * The line's summary row: one element whether or not the line opens, so a running call that
 * finishes and gains details keeps its row, and only its caret and result fade in (ADE motion,
 * "Changing in place"). A row that opens is a button to the keyboard and assistive technology.
 */
export function ToolSummaryRow(props: {
  opens: boolean;
  opened: boolean;
  toggle: () => void;
  children: ReactNode;
}) {
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    props.toggle();
  };
  return props.opens ? (
    <div
      className={styles.summary}
      role="button"
      tabIndex={0}
      aria-expanded={props.opened}
      onClick={props.toggle}
      onKeyDown={keys}
    >
      {props.children}
    </div>
  ) : (
    <div className={styles.summary}>{props.children}</div>
  );
}
