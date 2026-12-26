import type { ReactNode, Ref } from "react";

import styles from "./MetaLine.module.css";

/**
 * A line of meta text beside the content it tells about, such as what became of a question. It
 * sets the type of everything it holds; `className` decides only where its parts stand.
 */
export function MetaLine({
  children,
  className,
  ref,
}: {
  children: ReactNode;
  className?: string | undefined;
  ref?: Ref<HTMLDivElement> | undefined;
}) {
  return (
    <div ref={ref} className={[styles.line, className].filter(Boolean).join(" ")}>
      {children}
    </div>
  );
}

/**
 * Words of a meta line in one tone: `quiet` for what asks nothing of the person, such as finished
 * work or a separator, and `attention` for what waits on them.
 */
export function MetaWords(props: { tone: "quiet" | "attention"; children: ReactNode }) {
  return (
    <span className={styles.words} data-tone={props.tone}>
      {props.children}
    </span>
  );
}
