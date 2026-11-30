// A message's Markdown as blocks, read once each (ADE motion, "A reply streams"; ADE performance,
// "Deferred heavy content"). A reply streams by growing at its end, so every block but the last
// has its final text: it is lexed once and kept, and each new frame lexes only the text after the
// kept blocks. A long reply then costs a frame its last block, not the whole message.
import type { Links, Token, Tokens } from "marked";

import { lexBlocksAfter } from "./lexer";
import { settleTail } from "./settle";

/** A message's blocks: the kept ones, which never change again, and the ones still open. */
export interface Split {
  /** Every block in order; the kept ones are the same objects from one split to the next. */
  readonly blocks: readonly Token[];
  /** How many of `blocks` are kept. */
  readonly kept: number;
}

interface Kept {
  /** The source the kept blocks were read from: the message's start. */
  readonly source: string;
  readonly blocks: readonly Token[];
  /** The link definitions the kept blocks made, which later blocks may use. */
  readonly links: Links;
}

const NOTHING: Kept = { source: "", blocks: [], links: {} };
/** A line that may become one more item of the list above it. */
const MARKER_SO_FAR = /^ {0,3}(?:[-+*]|\d{1,9}[.)]?)\s*$/u;

/**
 * How many of `tokens` are closed: all before the last one that draws something. The last stays
 * open, since more text may join it, and so does a list right before a line that may yet turn
 * into its next item.
 */
function closedCount(tokens: readonly Token[]): number {
  const last = tokens.findLastIndex((token) => token.type !== "space");
  if (last <= 0) return 0;
  const previous = tokens.slice(0, last).findLastIndex((token) => token.type !== "space");
  const open = tokens[last];
  const joins =
    tokens[previous]?.type === "list" &&
    open?.type === "paragraph" &&
    MARKER_SO_FAR.test(open.raw.trimEnd());
  return joins ? previous : last;
}

/**
 * Splits one message's text as it grows. While the text streams, it keeps what the last text's
 * closed blocks were, so a text that extends the last one lexes only what follows them. Any other
 * text starts over, and so does the text once it has stopped streaming: a finished reply is read
 * whole, as the same reply is when history loads it. The result depends on the text alone, never
 * on the texts before it.
 */
export class BlockSplitter {
  private kept: Kept = NOTHING;
  private last: { text: string; live: boolean; split: Split } | null = null;

  /**
   * The blocks of `text`. A `live` text still streams, so its end is read as it will be once its
   * open syntax closes.
   */
  split(text: string, live: boolean): Split {
    if (this.last?.text === text && this.last.live === live) return this.last.split;
    const source = text.replaceAll("\r\n", "\n");
    // A text that no longer streams is read whole, once, so what it draws never depends on how
    // it arrived: a link defined in a later block resolves, and a block kept too early is undone.
    if (!live || !source.startsWith(this.kept.source)) this.kept = NOTHING;
    const kept = this.kept;
    const tail = source.slice(kept.source.length);
    const tokens = lexBlocksAfter(live ? settleTail(tail) : tail, kept.links);
    const closed = tokens.slice(0, closedCount(tokens));
    const read = closed.map((token) => token.raw).join("");
    // The lexer's tokens hold their own source; if they ever differ from it, nothing is kept.
    if (closed.length > 0 && tail.startsWith(read)) {
      const links = { ...kept.links };
      for (const token of closed)
        if (token.type === "def") links[(token as Tokens.Def).tag] ??= token as Tokens.Def;
      this.kept = {
        source: kept.source + read,
        blocks: [...kept.blocks, ...closed.filter(draws)],
        links,
      };
    }
    const open = tokens.slice(this.kept === kept ? 0 : closed.length).filter(draws);
    const split = { blocks: [...this.kept.blocks, ...open], kept: this.kept.blocks.length };
    this.last = { text, live, split };
    return split;
  }
}

/** Whether a block puts anything on screen; blank lines and link definitions do not. */
function draws(token: Token): boolean {
  return token.type !== "space" && token.type !== "def";
}
