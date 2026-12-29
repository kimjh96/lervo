import { useState } from "react";

import { BlockSplitter } from "../blocks";
import shared from "../markdown-blocks.module.css";
import styles from "./Markdown.module.css";
import { MarkdownBlock } from "../MarkdownBlock/MarkdownBlock";

/**
 * An agent's text as Markdown (CommonMark with GitHub's tables and strikethrough, and emphasis
 * that reads CJK text as its writers mean it). The lexer's tokens become React elements directly,
 * so no HTML string is ever injected: raw HTML in the text shows as text. Links show their text
 * in the link color with the address as a hint; they do not navigate the window.
 *
 * The text is read block by block, and a block whose text is final is read and drawn once. A
 * `live` text still streams (ADE motion, "A reply streams"): only its last block is read again as
 * it grows, with its open syntax drawn as closed, and a block that starts while the person
 * watches fades in. The blocks a message first shows with, and the first block of a reply, which
 * arrives with its row, show at once. While it streams, each block, and each item of a list, is
 * drawn as a picture of its own (`.growing`).
 */
export default function Markdown(props: { text: string; live?: boolean | undefined }) {
  const live = props.live === true;
  const [splitter] = useState(() => new BlockSplitter());
  const split = splitter.split(props.text, live);
  const [shownAtFirst] = useState(split.blocks.length);
  return (
    <div className={live ? `${styles.markdown} ${shared.growing}` : styles.markdown}>
      {split.blocks.map((token, index) => (
        // Blocks have no identity beyond their order within one message, which only grows.
        <MarkdownBlock
          key={index}
          token={token}
          arrives={live && index > 0 && index >= shownAtFirst}
        />
      ))}
    </div>
  );
}
