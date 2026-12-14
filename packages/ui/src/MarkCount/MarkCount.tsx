import styles from "./MarkCount.module.css";
import { Presence } from "../Presence";

/**
 * The count in a group of small round marks for the ones the group does not show, such as "+2":
 * a circle the size of a mark on a quiet fill, with secondary figures, so it reads as a number
 * and not as a person. A new count crosses the old one in the circle, which stays. It is
 * decorative: the group's owner names every member in its accessible name.
 */
export function MarkCount(props: {
  /** The count as the person reads it, such as "+2", from the caller's message catalog. */
  children: string;
}) {
  return (
    <span className={styles.count} aria-hidden="true">
      <Presence
        as="span"
        className={styles.face}
        contentKey={props.children}
        fill
        enterOnMount={false}
      >
        <span className={styles.figures}>{props.children}</span>
      </Presence>
    </span>
  );
}
