import type { ReactNode } from "react";
import { Presence } from "@lervo/ui";

import styles from "./ToolResult.module.css";

/**
 * The line's end, where its result shows. A running call that finishes fades its result in and
 * opens its width, and a result that changes crossfades in place; a line that mounts with its
 * result, as in loaded history, shows it at once (ADE motion, "Changing in place", principle 8).
 */
export function ToolResult(props: { result: { key: string; words: ReactNode } | null }) {
  const { result } = props;
  return (
    <Presence
      as="span"
      className={styles.resultPlace}
      enterOnMount={false}
      contentKey={result?.key ?? "none"}
    >
      {result === null ? null : (
        <span
          className={styles.result}
          data-status={result.key === "failed" ? "failed" : undefined}
        >
          {result.words}
        </span>
      )}
    </Presence>
  );
}
