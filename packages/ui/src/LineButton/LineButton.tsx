import type { ReactNode } from "react";

import styles from "./LineButton.module.css";

/**
 * A line of a conversation or a list that is pressed as a whole, such as a turn summary or a notice
 * that opens to more. It takes the line's font and color, so the line reads as text; what it holds
 * lays out the line's parts.
 */
export function LineButton(props: {
  onClick: () => void;
  children: ReactNode;
  /** Set on a line that opens or closes what it says more about. */
  expanded?: boolean | undefined;
  /**
   * `hover`: the words stay where text would sit, and the pointer's tint takes a small room around
   * them. `flush`: the line draws nothing; its content holds its own room, and the surface around
   * it may answer the pointer, as a notice's tint does.
   */
  room: "hover" | "flush";
  /** `content` is as wide as its words; `line` fills its row. */
  width: "content" | "line";
  /** Where the focus ring sits: inside the line's edge, or outside a line with no room of its
   * own beside its first part. */
  ring?: "inset" | "outset" | undefined;
}) {
  return (
    <button
      type="button"
      className={styles.line}
      data-room={props.room}
      data-width={props.width}
      data-ring={props.ring ?? "inset"}
      aria-expanded={props.expanded}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}
