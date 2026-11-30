import { Lexer, type Links, type MarkedOptions, type Token } from "marked";

import { cjkFriendlyEmphasis } from "./cjk-emphasis";

/** How the ADE reads Markdown: CommonMark with GitHub's tables and strikethrough, CJK-friendly. */
const options: MarkedOptions = { gfm: true, ...cjkFriendlyEmphasis };

/**
 * A text's blocks. A text that continues one already read takes the link definitions the earlier
 * part made as `links`, so a reference in this part finds a definition made before it.
 */
export function lexBlocks(text: string, links: Links = {}): Token[] {
  const lexer = new Lexer(options);
  Object.assign(lexer.tokens.links, links);
  return lexer.lex(text);
}

/** One line's inline tokens, for a place that shows no blocks. */
export function lexInline(text: string): Token[] {
  return Lexer.lexInline(text, options);
}
