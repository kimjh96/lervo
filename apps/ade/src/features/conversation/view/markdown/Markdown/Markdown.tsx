import type { Token, Tokens } from "marked";
import { cloneElement, isValidElement, memo, type ReactNode, useState } from "react";
import { useScrollFocus } from "@lervo/ui";

import { BlockSplitter } from "../blocks";
import { inline } from "../inline";
import styles from "./Markdown.module.css";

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
    <div className={live ? `${styles.markdown} ${styles.growing}` : styles.markdown}>
      {split.blocks.map((token, index) => (
        // Blocks have no identity beyond their order within one message, which only grows.
        <Block key={index} token={token} arrives={live && index > 0 && index >= shownAtFirst} />
      ))}
    </div>
  );
}

/**
 * One block of a message. A kept block is the same token on every render, so it never renders
 * again. `arrives` counts only when the block first shows: it then fades in once, and the fade's
 * class leaves with its end, so a block that changes its element later never fades again.
 */
const Block = memo(
  function Block(props: { token: Token; arrives: boolean }) {
    const [arriving, setArriving] = useState(props.arrives);
    const element = block(props.token, 0);
    if (!arriving || !isValidElement<ArrivingProps>(element)) return element;
    const own = element.props.className;
    return cloneElement(element, {
      className: own === undefined ? styles.arriving : `${own} ${styles.arriving}`,
      onAnimationEnd: () => setArriving(false),
    });
  },
  (before, after) => before.token === after.token,
);

/** What a block's own element takes while it fades in. */
interface ArrivingProps {
  className?: string | undefined;
  onAnimationEnd?: () => void;
}

function blocks(tokens: readonly Token[]): ReactNode[] {
  return tokens.map((token, index) => block(token, index));
}

function block(token: Token, key: number): ReactNode {
  switch (token.type) {
    case "heading": {
      const heading = token as Tokens.Heading;
      return (
        <p key={key} className={styles.heading} data-depth={Math.min(heading.depth, 3)}>
          {inline(heading.tokens)}
        </p>
      );
    }
    case "paragraph":
      return <p key={key}>{inline((token as Tokens.Paragraph).tokens)}</p>;
    case "code": {
      const code = token as Tokens.Code;
      return <CodeBlock key={key} language={code.lang || undefined} text={code.text} />;
    }
    case "blockquote":
      return (
        <blockquote key={key} className={styles.quote}>
          {blocks((token as Tokens.Blockquote).tokens)}
        </blockquote>
      );
    case "list": {
      const list = token as Tokens.List;
      const items = list.items.map((item, index) => (
        // List items have no identity beyond their order within one immutable message.
        <li key={index}>
          {/* motion: A reply streams */}
          {item.task ? <span aria-hidden="true">{item.checked ? "☑ " : "☐ "}</span> : null}
          {listItem(item)}
        </li>
      ));
      return list.ordered ? (
        <ol
          key={key}
          className={styles.list}
          start={typeof list.start === "number" ? list.start : undefined}
        >
          {items}
        </ol>
      ) : (
        <ul key={key} className={styles.list}>
          {items}
        </ul>
      );
    }
    case "table": {
      const table = token as Tokens.Table;
      return (
        <TableFrame key={key}>
          <table className={styles.table}>
            <thead>
              <tr>
                {table.header.map((cell, index) => (
                  <th key={index} style={{ textAlign: cell.align ?? undefined }}>
                    {inline(cell.tokens)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, index) => (
                    <td key={index} style={{ textAlign: cell.align ?? undefined }}>
                      {inline(cell.tokens)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </TableFrame>
      );
    }
    case "hr":
      return <hr key={key} className={styles.rule} />;
    case "space":
      return null;
    case "html":
      return <p key={key}>{(token as Tokens.HTML).text}</p>;
    default:
      return "tokens" in token && Array.isArray(token.tokens) ? (
        <p key={key}>{inline(token.tokens as Token[])}</p>
      ) : (
        <p key={key}>{"text" in token ? String(token.text) : ""}</p>
      );
  }
}

/** A list item's content: tight items hold inline text, loose ones hold blocks. */
function listItem(item: Tokens.ListItem): ReactNode {
  // The item's checkbox shows before its content.
  const content = item.tokens.filter((token) => token.type !== "checkbox");
  if (content.every((token) => token.type === "text" || token.type === "space"))
    return content.map((token, index) =>
      token.type === "text" ? (
        <span key={index}>{inline(textTokens(token as Tokens.Text))}</span>
      ) : null,
    );
  return blocks(content);
}

function textTokens(token: Tokens.Text): Token[] {
  return token.tokens ?? [{ type: "text", raw: token.raw, text: token.text } as Tokens.Text];
}

/** A code block, which scrolls sideways and is reachable by keyboard while it overflows. */
function CodeBlock(props: { language: string | undefined; text: string }) {
  const scrolls = useScrollFocus<HTMLPreElement>();
  return (
    <pre ref={scrolls} className={styles.code} data-language={props.language}>
      <code>{props.text}</code>
    </pre>
  );
}

/** A wide table's frame, which scrolls sideways and is reachable by keyboard while it overflows. */
function TableFrame(props: { children: ReactNode }) {
  const scrolls = useScrollFocus<HTMLDivElement>();
  return (
    <div ref={scrolls} className={styles.tableFrame}>
      {props.children}
    </div>
  );
}
