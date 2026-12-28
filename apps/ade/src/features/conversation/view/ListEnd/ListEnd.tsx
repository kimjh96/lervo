import styles from "../Conversation/Conversation.module.css";

/**
 * The end of the conversation's list, `length` px down. The list is as long as this mark is far
 * down: a box that tall, given a new height at each arrival, had the whole window drawn again
 * (`.end`).
 */
export function ListEnd({ length }: { length: number }) {
  return (
    <div
      className={styles.end}
      data-list-end=""
      style={{ insetBlockEnd: `calc(100% - ${length}px)` }}
    />
  );
}
