import type { Token, Tokens } from "marked";
import { Fragment, type ReactNode } from "react";

import styles from "./Markdown/Markdown.module.css";
import { JudgedMentionText } from "../JudgedMentionText/JudgedMentionText";

/** The inline Markdown a place may show. What it leaves out shows as its text, without symbols. */
export type InlineMark = "strong" | "em" | "del" | "code" | "link";

const EVERY_MARK: ReadonlySet<InlineMark> = new Set(["strong", "em", "del", "code", "link"]);

/** Inline tokens as React elements, with only the marks the place shows. */
export function inline(
  tokens: readonly Token[] | undefined,
  marks: ReadonlySet<InlineMark> = EVERY_MARK,
): ReactNode[] {
  return (tokens ?? []).map((token, index) => span(token, index, marks));
}

function span(token: Token, key: number, marks: ReadonlySet<InlineMark>): ReactNode {
  switch (token.type) {
    case "strong":
    case "em":
    case "del": {
      const Mark = token.type as "strong" | "em" | "del";
      const content = inline((token as Tokens.Strong | Tokens.Em | Tokens.Del).tokens, marks);
      return marks.has(Mark) ? (
        <Mark key={key}>{content}</Mark>
      ) : (
        <Fragment key={key}>{content}</Fragment>
      );
    }
    case "codespan": {
      const code = (token as Tokens.Codespan).text;
      return marks.has("code") ? (
        <code key={key} className={styles.inlineCode}>
          {code}
        </code>
      ) : (
        code
      );
    }
    case "link": {
      const link = token as Tokens.Link;
      const content = inline(link.tokens, marks);
      return marks.has("link") ? (
        <span key={key} className={styles.link} title={link.href}>
          {content}
        </span>
      ) : (
        <Fragment key={key}>{content}</Fragment>
      );
    }
    case "image":
      return <span key={key}>{(token as Tokens.Image).text}</span>;
    case "br":
      return <br key={key} />;
    case "text": {
      const text = token as Tokens.Text;
      return text.tokens === undefined ? (
        <JudgedMentionText key={key} text={text.text} />
      ) : (
        <span key={key}>{inline(text.tokens, marks)}</span>
      );
    }
    default:
      return "text" in token ? String(token.text) : null;
  }
}
