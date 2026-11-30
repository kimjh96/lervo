import { Hooks, type MarkedOptions, Tokenizer, type Tokens } from "marked";

import { cjkEndsAt, cjkStartsAt, hasCjk } from "./cjk-characters";

// CommonMark lets `**` close only where it is "right-flanking": after punctuation, that needs a
// space or more punctuation to follow. Korean, Japanese, and Chinese attach the next word
// directly, so `**"quoted"**를` and `**(note)**는` kept their asterisks. The CJK-friendly amendment
// (https://github.com/tats-u/markdown-cjk-friendly, specification.md) lets a run beside a CJK
// character open and close whatever its other side holds.
//
// marked reads a run's sides from a masked copy of the text, never from the text it returns, and
// `emStrongMask` is its hook for changing that copy. So this changes one character of the copy
// beside such a run, to the kind of character on the run's other side, and marked's own pairing
// does the rest. Code keeps its asterisks because marked has masked it before the hook runs, and
// text without a CJK character returns the copy untouched.

/** The stand-ins the mask takes. marked's own masking writes only `a`, `[`, `]`, and `+`. */
const SYMBOL = ".";
const LETTER = "\u{e000}";

const DELIMITERS = "*_~";
// Underscores are left as they are: the amendment gives `_` the same openers and closers as
// CommonMark, since `_` opens only after a space or punctuation and closes only before them.
const RUNS = /\*+|~+/gu;
const WHITESPACE = /^\s$/u;
const PUNCTUATION = /^[\p{P}\p{S}]$/u;

type Side = "space" | "symbol" | "letter";

/** How marked reads the character on one side of a run of `delimiter`. */
function sideOf(character: string, delimiter: string): Side {
  if (WHITESPACE.test(character)) return "space";
  // marked reads `~` beside asterisks as a letter, so strikethrough nests inside emphasis.
  if (delimiter === "*" && character === "~") return "letter";
  return PUNCTUATION.test(character) ? "symbol" : "letter";
}

/**
 * Whether the run of one delimiter that touches `index` from `step`'s side reads the same
 * whatever stands at `index`: there is none, or its far side is a space or the text's edge.
 */
function free(mask: string, index: number, step: -1 | 1): boolean {
  const delimiter = mask[index + step] ?? "";
  if (delimiter === "" || !DELIMITERS.includes(delimiter)) return true;
  let far = index + step;
  while (mask[far] === delimiter) far += step;
  return far < 0 || far >= mask.length || WHITESPACE.test(mask[far] ?? "");
}

/**
 * marked's masked text with each run of `*` or `~` beside a CJK character made to read as both
 * an opener and a closer. A run reads so when both its sides are the same kind, so the side
 * before it takes the kind of the side after it. The side after it changes instead when the one
 * before is a delimiter or another run reads it. A run that neither change fits keeps
 * CommonMark's reading, which happens only between runs one character apart.
 *
 * The result has the length of `mask`, so a reader that must agree with the lexer about which
 * runs open and close, as the one that closes a streaming reply's open syntax does, reads each
 * run's two sides from it by CommonMark's rule.
 */
export function cjkFriendlyMask(mask: string): string {
  if (!hasCjk(mask)) return mask;
  let friendly = "";
  let copied = 0;
  for (const run of mask.matchAll(RUNS)) {
    const start = run.index;
    const end = start + run[0].length;
    const delimiter = run[0].charAt(0);
    const previous = [...mask.slice(Math.max(copied, start - 2), start)].at(-1) ?? "";
    const next = String.fromCodePoint(mask.codePointAt(end) ?? 0x20);
    if (previous === "") continue;
    const before = sideOf(previous, delimiter);
    const after = sideOf(next, delimiter);
    if (before === "space" || after === "space" || before === after) continue;
    if (!cjkEndsAt(mask, start) && !cjkStartsAt(mask, end)) continue;
    const previousAt = start - previous.length;
    const nextEnd = end + next.length;
    if (!DELIMITERS.includes(previous) && free(mask, previousAt, -1)) {
      const standIn = after === "symbol" ? SYMBOL : LETTER;
      friendly += mask.slice(copied, previousAt) + standIn.repeat(previous.length);
      copied = start;
    } else if (!DELIMITERS.includes(next) && free(mask, nextEnd - 1, 1)) {
      const standIn = before === "symbol" ? SYMBOL : LETTER;
      friendly += mask.slice(copied, end) + standIn.repeat(next.length);
      copied = nextEnd;
    }
  }
  return friendly + mask.slice(copied);
}

const isStandIn = (character: string | undefined) => character === SYMBOL || character === LETTER;

/**
 * The character before the run that opens `source`, as the mask reads that run. marked takes an
 * opener's two sides from the text, not from the mask, so a change the mask made has to be handed
 * over. A stand-in before the run goes as it is. A stand-in after the run goes as a symbol before
 * it, because marked lets a run open after a symbol whatever follows.
 */
function previousInMask(source: string, mask: string, previous: string): string {
  if (previous === "") return previous;
  const at = mask.length - source.length;
  if (isStandIn(mask[at - 1])) return mask[at - 1] ?? previous;
  let length = 1;
  while (source[length] === source[0]) length += 1;
  const after = mask[at + length];
  return isStandIn(after) && after !== source[length] ? SYMBOL : previous;
}

class CjkFriendlyHooks extends Hooks {
  override emStrongMask(mask: string): string {
    return cjkFriendlyMask(mask);
  }
}

class CjkFriendlyTokenizer extends Tokenizer {
  override emStrong(
    source: string,
    mask: string,
    previous = "",
  ): Tokens.Em | Tokens.Strong | undefined {
    const seen = source.startsWith("*") ? previousInMask(source, mask, previous) : previous;
    return super.emStrong(source, mask, seen);
  }

  override del(source: string, mask: string, previous = ""): Tokens.Del | undefined {
    return super.del(source, mask, previousInMask(source, mask, previous));
  }
}

/** The lexer options that make emphasis and strikethrough CJK-friendly. */
export const cjkFriendlyEmphasis: Pick<MarkedOptions, "hooks" | "tokenizer"> = {
  hooks: new CjkFriendlyHooks(),
  tokenizer: new CjkFriendlyTokenizer(),
};
