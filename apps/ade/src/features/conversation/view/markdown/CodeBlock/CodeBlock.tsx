import { useScrollFocus } from "@lervo/ui";

import styles from "./CodeBlock.module.css";

/** A code block, which scrolls sideways and is reachable by keyboard while it overflows. */
export function CodeBlock(props: { language: string | undefined; text: string }) {
  const scrolls = useScrollFocus<HTMLPreElement>();
  return (
    <pre ref={scrolls} className={styles.code} data-language={props.language}>
      <code>{props.text}</code>
    </pre>
  );
}
