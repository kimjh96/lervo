import styles from "./SweepingWords.module.css";

/**
 * Words with the working line's sweep, for a line built of its own parts, such as the
 * conversation's status line, so no stylesheet outside the design system composes its class.
 * Words cut short by an ellipsis stand `still`: the sweep draws whole words, over the ellipsis too.
 */
export function SweepingWords(props: { children: string; still?: boolean }) {
  if (props.still === true) return <span className={styles.still}>{props.children}</span>;
  return (
    <span className={styles.label}>
      {props.children}
      <span className={styles.light} aria-hidden="true">
        <span className={styles.words} data-swept={props.children} />
        <span className={styles.words} data-swept={props.children} data-lit="" />
      </span>
    </span>
  );
}
