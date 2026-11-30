// The characters the CommonMark CJK-friendly amendment names. The bounds are the "CJK characters"
// table of https://github.com/tats-u/markdown-cjk-friendly (ranges.md, Unicode 18): East Asian
// Width W, F, or H without a default emoji presentation, and the Hangul script. A newer Unicode
// version replaces them from that file. JavaScript's regular expressions have no East Asian Width
// property to derive them from.

/** The first and last code point of each range of CJK characters, in order. */
const CJK_BOUNDS = [
  0x1100, 0x11ff, 0x20a9, 0x20a9, 0x2329, 0x232a, 0x2630, 0x2637, 0x268a, 0x268f, 0x2e80, 0x2e99,
  0x2e9b, 0x2ef3, 0x2f00, 0x2fd5, 0x2ff0, 0x303e, 0x3041, 0x3096, 0x3099, 0x30ff, 0x3105, 0x312f,
  0x3131, 0x318e, 0x3190, 0x31e5, 0x31ef, 0x321e, 0x3220, 0x3247, 0x3250, 0xa48c, 0xa490, 0xa4c6,
  0xa960, 0xa97c, 0xac00, 0xd7a3, 0xd7b0, 0xd7c6, 0xd7cb, 0xd7fb, 0xf900, 0xfaff, 0xfe10, 0xfe19,
  0xfe30, 0xfe52, 0xfe54, 0xfe66, 0xfe68, 0xfe6b, 0xff01, 0xffbe, 0xffc2, 0xffc7, 0xffca, 0xffcf,
  0xffd2, 0xffd7, 0xffda, 0xffdc, 0xffe0, 0xffe6, 0xffe8, 0xffee, 0x16fe0, 0x16fe4, 0x16ff0,
  0x16ff6, 0x17000, 0x18cda, 0x18cff, 0x18d20, 0x18d80, 0x18df2, 0x18e00, 0x19191, 0x191a0, 0x191d2,
  0x1aff0, 0x1aff3, 0x1aff5, 0x1affb, 0x1affd, 0x1affe, 0x1b000, 0x1b128, 0x1b132, 0x1b132, 0x1b150,
  0x1b152, 0x1b155, 0x1b155, 0x1b164, 0x1b168, 0x1b170, 0x1b2fb, 0x1d300, 0x1d356, 0x1d360, 0x1d376,
  0x1f1ae, 0x1f1ae, 0x1f200, 0x1f200, 0x1f202, 0x1f202, 0x1f210, 0x1f219, 0x1f21b, 0x1f22e, 0x1f230,
  0x1f231, 0x1f237, 0x1f237, 0x1f23b, 0x1f23b, 0x1f240, 0x1f248, 0x1f260, 0x1f265, 0x1f7da, 0x1f7da,
  0x20000, 0x3fffd,
];

/** The body of a character class that matches one CJK character. */
const CJK = CJK_BOUNDS.map((bound, index) => {
  const codePoint = `\\u{${bound.toString(16)}}`;
  return index % 2 === 0 ? codePoint : `-${codePoint}`;
}).join("");
/** A quotation mark that its variation selector makes fullwidth ("CJK ambiguous punctuation"). */
const FULLWIDTH_QUOTE = "[\\u2018\\u2019\\u201c\\u201d]\\ufe01";
/** An ideographic variation selector, which only ever follows a CJK character. */
const IDEOGRAPHIC_SELECTOR = "\\u{e0100}-\\u{e01ef}";
/** A general-use variation selector other than the emoji one, which a CJK character may carry. */
const TEXT_SELECTOR = "\\ufe00-\\ufe0e";

const anywhere = new RegExp(`[${CJK}${IDEOGRAPHIC_SELECTOR}]|${FULLWIDTH_QUOTE}`, "u");
const atEnd = new RegExp(
  `(?:[${CJK}][${TEXT_SELECTOR}]?|[${IDEOGRAPHIC_SELECTOR}]|${FULLWIDTH_QUOTE})$`,
  "u",
);
const atStart = new RegExp(`^(?:[${CJK}]|${FULLWIDTH_QUOTE})`, "u");

/** The longest CJK sequence in UTF-16 units: a supplementary character and its selector. */
const SEQUENCE_UNITS = 4;

/** Whether `text` holds any CJK character at all. */
export function hasCjk(text: string): boolean {
  return anywhere.test(text);
}

/** Whether a CJK character, with its variation selector if it has one, ends just before `index`. */
export function cjkEndsAt(text: string, index: number): boolean {
  return atEnd.test(text.slice(Math.max(0, index - SEQUENCE_UNITS), index));
}

/** Whether a CJK character starts at `index`. */
export function cjkStartsAt(text: string, index: number): boolean {
  return atStart.test(text.slice(index, index + SEQUENCE_UNITS));
}
