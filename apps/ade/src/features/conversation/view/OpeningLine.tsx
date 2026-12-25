import type { KeyboardEvent, ReactNode } from "react";
import { DisclosureCaret, Presence } from "@lervo/ui";

import styles from "./OpeningLine.module.css";

/**
 * A quiet line of the conversation that opens what stands under it: a tool call's, or the words
 * after a held answer. It is one element whether or not it opens, so a running call that finishes
 * and gains details keeps its row, and only its caret and result fade in (ADE motion, "Changing in
 * place"). A line that opens is a button to the keyboard and assistive technology.
 */
export function OpeningLine(props: {
  opens: boolean;
  opened: boolean;
  toggle: () => void;
  children: ReactNode;
}) {
  const { opens, opened, toggle } = props;
  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    toggle();
  };
  const parts = (
    <>
      {/* A line with nothing to show lines up with the others: the caret's place, then its words.
          A call that gains details as it finishes fades its caret in. */}
      <span className={styles.caret}>
        <Presence as="span" enterOnMount={false}>
          {opens ? <DisclosureCaret open={opened} turn="end-down" /> : null}
        </Presence>
      </span>
      {props.children}
    </>
  );
  return opens ? (
    <div
      className={styles.line}
      role="button"
      tabIndex={0}
      aria-expanded={opened}
      onClick={toggle}
      onKeyDown={keys}
    >
      {parts}
    </div>
  ) : (
    <div className={styles.line}>{parts}</div>
  );
}
