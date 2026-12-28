import styles from "./WorkingLine.module.css";
import { Presence } from "../Presence";

/**
 * What an agent is doing right now, such as "Writing a reply". A highlight sweeps across the
 * words while the work lasts, so the line reads as alive without moving the layout (ADE motion,
 * "Working status"). It is the conversation's only looping motion, and it stops under reduced
 * motion and while the window is hidden. When the activity changes, the words crossfade in place.
 */
export function WorkingLine(props: { label: string; className?: string | undefined }) {
  return (
    <p className={[styles.line, props.className].filter(Boolean).join(" ")} role="status">
      <span className={styles.dot} aria-hidden="true" />
      <Presence as="span" contentKey={props.label}>
        <SweepingWords>{props.label}</SweepingWords>
      </Presence>
    </p>
  );
}

/**
 * Words with the working line's sweep, for a line built of its own parts, such as the
 * conversation's status line, so no stylesheet outside the design system composes its class.
 * Words on one line only. `still` leaves the sweep out: for a copy laid out to be measured, and for
 * words an ellipsis cuts, since the light would show the cut words over it.
 */
export function SweepingWords(props: { children: string; still?: boolean | undefined }) {
  if (props.still === true) return <span className={styles.label}>{props.children}</span>;
  return (
    <span className={`${styles.label} ${styles.swept}`}>
      {props.children}
      {/* motion: Fixed parts */}
      <span className={styles.light} aria-hidden="true">
        <span className={styles.band}>
          <span className={styles.unlit}>
            <span className={styles.copy} data-words={props.children} />
          </span>
          <span className={styles.lit}>
            <span className={styles.copy} data-words={props.children} />
          </span>
        </span>
      </span>
    </span>
  );
}
