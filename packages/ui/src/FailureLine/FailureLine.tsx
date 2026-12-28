import type { ReactNode } from "react";

import { LineButton } from "../LineButton";
import styles from "./FailureLine.module.css";

/**
 * A failure in a list that opens where it can be put right. Only its dot has the failure color; its
 * words wrap and start where the list's rows' words do. `more` counts the failures behind it.
 */
export function FailureLine(props: {
  onClick: () => void;
  children: ReactNode;
  more?: { readonly text: string; readonly label: string } | undefined;
}) {
  const { more } = props;
  return (
    <div className={styles.line}>
      <LineButton room="flush" width="line" onClick={props.onClick}>
        <span className={styles.body}>
          <span className={styles.lead}>
            <span className={styles.dot} />
          </span>
          <span className={styles.text}>
            {props.children}
            {/* motion: Fixed parts */}
            {more === undefined ? null : (
              <span className={styles.more} role="img" aria-label={more.label}>
                {more.text}
              </span>
            )}
          </span>
        </span>
      </LineButton>
    </div>
  );
}
