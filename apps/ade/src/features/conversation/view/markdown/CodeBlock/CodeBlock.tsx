import { WideBlock } from "@lervo/ui";

import styles from "./CodeBlock.module.css";

/** A code block, which scrolls sideways when its lines are wider than the message. */
export function CodeBlock(props: { language: string | undefined; text: string }) {
  return (
    <WideBlock filled code={{ language: props.language }} wordsClassName={styles.code}>
      <code>{props.text}</code>
    </WideBlock>
  );
}
