// How many lines a text wraps to, from the widths of its words. A row's height is known only once it
// is drawn, and the virtual list needs one before that; a count of characters put 16 of 800 rows one
// line off (conversation-scroll.md).

/** The faces a conversation draws its text in. */
export type Face = "body" | "strong" | "heading" | "title" | "code" | "cell" | "cellHead";

/** How wide `text` is on one line in `face`, in pixels. */
export type TextWidth = (text: string, face: Face) => number;

/** A part of a line in one face, and the room the face keeps on each side of it. */
export interface Run {
  readonly text: string;
  readonly face: Face;
  readonly sidePx?: number;
}

const WIDE =
  "\\u1100-\\u11ff\\u2e80-\\ua4cf\\ua960-\\ua97f\\uac00-\\ud7ff\\uf900-\\ufaff\\uff00-\\uffef";
/** Spaces, one wide character, a dash, or a stretch of others with the hyphen or mark that ends it. */
const PIECE = new RegExp(` +|[${WIDE}]|—|[^ ${WIDE}\\-–—…?]*[-–…?]|[^ ${WIDE}\\-–—…?]+`, "gu");
const IS_WIDE = new RegExp(`^[${WIDE}]`, "u");
/** What never starts a line, and what never ends one (Unicode line breaking, UAX #14). */
const NEVER_STARTS =
  /^[\s!%),./:;?\]}'"’”…–\u3001\u3002\u300d\u300f\uff01\uff09\uff0c\uff1a\uff1f]/u;
const NEVER_ENDS = /[([{'"‘“\u300c\u300e\uff08]$/u;
/** Where WebKit ends a line inside a word; a slash is not among them. */
const BREAKS_AFTER = /[-–—…?]$/u;
/** A hyphen that signs a number, which stays with it. */
const SIGN = /(?:^|[^\p{L}\p{N}])-$/u;

/** How many lines `runs` wrap to in `widthPx`, and at least one. Spaces hang past a line's end. */
export function wrappedLines(runs: readonly Run[], widthPx: number, width: TextWidth): number {
  let lines = 1;
  let filled = 0;
  for (const { px, spacePx } of wordsOf(runs, width)) {
    if (filled > 0 && filled + px > widthPx) {
      lines += 1;
      filled = 0;
    }
    // A word longer than a line breaks anywhere.
    const more = px > widthPx ? Math.ceil(px / widthPx) - 1 : 0;
    lines += more;
    filled += px - more * widthPx + spacePx;
  }
  return lines;
}

/** How wide the widest of the words in `runs` is. */
export function widestWord(runs: readonly Run[], width: TextWidth): number {
  return wordsOf(runs, width).reduce((widest, { px }) => Math.max(widest, px), 0);
}

/** What a line keeps whole, and the spaces after it. */
interface Word {
  px: number;
  spacePx: number;
}

function wordsOf(runs: readonly Run[], width: TextWidth): Word[] {
  const words: Word[] = [];
  let word: Word = { px: 0, spacePx: 0 };
  let before = "";
  const next = () => {
    words.push(word);
    word = { px: 0, spacePx: 0 };
  };
  for (const { text, face, sidePx = 0 } of runs) {
    let startPx = sidePx;
    for (const [piece] of text.matchAll(PIECE)) {
      if (piece.startsWith(" ")) word.spacePx += width(piece, face);
      else {
        if (word.spacePx > 0 || mayBreak(before, piece)) next();
        word.px += startPx + width(piece, face);
        startPx = 0;
      }
      before = piece;
    }
    word.px += startPx + sidePx;
  }
  next();
  return words;
}

/** Whether a line may end after `before` with `next` on the line after it, as WebKit breaks. */
function mayBreak(before: string, next: string): boolean {
  if (before === "") return false;
  if (NEVER_STARTS.test(next) || NEVER_ENDS.test(before)) return false;
  if (SIGN.test(before) && /^\d/u.test(next)) return false;
  return IS_WIDE.test(before) || IS_WIDE.test(next) || next === "—" || BREAKS_AFTER.test(before);
}
