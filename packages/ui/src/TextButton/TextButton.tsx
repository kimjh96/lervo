import type { MouseEvent, ReactNode } from "react";

import styles from "./TextButton.module.css";

/**
 * Words that act, inside a line or a sentence: a link that opens what it names, such as another
 * conversation, or quiet words that go somewhere, such as a title's parent. It takes the line's
 * font and has no box of its own; only the focus ring shows its edge.
 */
export function TextButton(props: {
  /** `link` reads in the link color and underlines under the pointer; `quiet` reads secondary
   * and turns primary under the pointer. */
  tone: "link" | "quiet";
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  children: ReactNode;
  /** Words that may be longer than their line, such as a title: they end in an ellipsis where the
   * line does, and the pointer shows them whole. */
  shortens?: boolean | undefined;
  /** A link whose target is not known yet reads as the sentence around it. */
  disabled?: boolean | undefined;
}) {
  return (
    <button
      type="button"
      className={styles.text}
      data-tone={props.tone}
      data-shortens={props.shortens === true ? "" : undefined}
      title={
        props.shortens === true && typeof props.children === "string" ? props.children : undefined
      }
      disabled={props.disabled}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}
