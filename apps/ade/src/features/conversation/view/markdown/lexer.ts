import { Lexer, type MarkedOptions, type Token } from "marked";

import { cjkFriendlyEmphasis } from "./cjk-emphasis";

/** How the ADE reads Markdown: CommonMark with GitHub's tables and strikethrough, CJK-friendly. */
const options: MarkedOptions = { gfm: true, ...cjkFriendlyEmphasis };

/** A whole text's blocks. */
export function lexBlocks(text: string): Token[] {
  return Lexer.lex(text, options);
}

/** One line's inline tokens, for a place that shows no blocks. */
export function lexInline(text: string): Token[] {
  return Lexer.lexInline(text, options);
}
