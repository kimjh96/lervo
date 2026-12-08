// ADR-0780: the parts of a stale document's window that freshness request pages carry when the
// window itself is over its bound. Parts are whole heading sections; a section over the part bound
// is cut at blank lines, and a paragraph over it at line ends. Every line keeps its one-based line
// number in the document, so a page's window anchors hunks against the whole document.
import {
  FRESHNESS_OMITTED_LINES,
  freshnessHeadingLines,
  type FreshnessDocumentWindow,
} from "./freshness-document-window.js";

/** One line a document window carries, with its one-based line number in the document. */
export interface FreshnessDocumentLine {
  number: number;
  text: string;
}

export interface FreshnessDocumentParts {
  /** The window's first heading, repeated on every page; null when the window has none. */
  title: FreshnessDocumentLine | null;
  /** In document order; every carried line other than the title is in exactly one part. */
  parts: FreshnessDocumentLine[][];
  /** Whether document lines follow the window's last carried line. */
  continues: boolean;
}

/**
 * The lines `window` carries, read back from the text `freshnessDocumentWindow` renders: without
 * sections, every line of the document; with them, each range, after one omitted-lines marker when
 * lines precede it. Null when the text does not match its sections.
 */
function carriedLines(
  window: FreshnessDocumentWindow,
): { lines: FreshnessDocumentLine[]; continues: boolean } | null {
  const text = window.text.split("\n");
  if (window.sections === undefined)
    return {
      lines: text.map((line, index) => ({ number: index + 1, text: line })),
      continues: false,
    };
  const lines: FreshnessDocumentLine[] = [];
  let at = 0;
  let next = 1;
  for (const section of window.sections) {
    if (section.startLine < next || section.endLine < section.startLine) return null;
    if (section.startLine > next) {
      if (text[at] !== FRESHNESS_OMITTED_LINES) return null;
      at += 1;
    }
    for (let number = section.startLine; number <= section.endLine; number += 1) {
      if (at >= text.length) return null;
      lines.push({ number, text: text[at]! });
      at += 1;
    }
    next = section.endLine + 1;
  }
  if (at === text.length) return { lines, continues: false };
  if (at === text.length - 1 && text[at] === FRESHNESS_OMITTED_LINES)
    return { lines, continues: true };
  return null;
}

function bytesOf(lines: readonly FreshnessDocumentLine[]): number {
  return Buffer.byteLength(lines.map((line) => line.text).join("\n"), "utf8");
}

/** `lines` cut before every index `starts` holds. */
function runs(
  lines: readonly FreshnessDocumentLine[],
  starts: (index: number) => boolean,
): FreshnessDocumentLine[][] {
  const result: FreshnessDocumentLine[][] = [];
  for (const [index, line] of lines.entries()) {
    const last = result.at(-1);
    if (last === undefined || starts(index)) result.push([line]);
    else last.push(line);
  }
  return result;
}

/** Consecutive runs joined while they stay within `maximumBytes`; a larger run stays alone. */
function pack(
  units: readonly FreshnessDocumentLine[][],
  maximumBytes: number,
): FreshnessDocumentLine[][] {
  const packed: FreshnessDocumentLine[][] = [];
  for (const unit of units) {
    const last = packed.at(-1);
    if (last !== undefined && bytesOf([...last, ...unit]) <= maximumBytes) last.push(...unit);
    else packed.push([...unit]);
  }
  return packed;
}

/** A section within `maximumBytes` per part: its paragraphs, then a long paragraph's lines. */
function sectionParts(
  section: readonly FreshnessDocumentLine[],
  maximumBytes: number,
): FreshnessDocumentLine[][] {
  if (bytesOf(section) <= maximumBytes) return [[...section]];
  const paragraphs = runs(
    section,
    (index) => section[index - 1]!.text.trim() === "" && section[index]!.text.trim() !== "",
  );
  return pack(
    paragraphs.flatMap((paragraph) =>
      bytesOf(paragraph) <= maximumBytes ? [paragraph] : paragraph.map((line) => [line]),
    ),
    maximumBytes,
  );
}

/**
 * The parts of `window` within `maximumBytes` each, in document order. A part starts at a heading
 * outside a fenced block or after omitted lines. Null when the window's text does not match its
 * sections. A single line over the bound is a part of its own, which the caller measures.
 */
export function freshnessDocumentParts(
  window: FreshnessDocumentWindow,
  maximumBytes: number,
): FreshnessDocumentParts | null {
  const carried = carriedLines(window);
  if (carried === null) return null;
  const { lines } = carried;
  const headings = freshnessHeadingLines(lines.map((line) => line.text));
  const title = headings[0] === undefined ? null : lines[headings[0]]!;
  const starts = new Set(headings);
  const sections = runs(
    lines,
    (index) => starts.has(index) || lines[index]!.number !== lines[index - 1]!.number + 1,
  )
    .map((section) => section.filter((line) => line !== title))
    .filter((section) => section.length > 0);
  return {
    title,
    parts: sections.flatMap((section) => sectionParts(section, maximumBytes)),
    continues: carried.continues,
  };
}

/**
 * The window one page carries: the title and `lines`, each range after one omitted-lines marker
 * when document lines precede it, and one marker at the end when document lines follow.
 */
export function freshnessDocumentPartWindow(
  parts: FreshnessDocumentParts,
  lines: readonly FreshnessDocumentLine[],
): Required<FreshnessDocumentWindow> {
  const carried = [...(parts.title === null ? [] : [parts.title]), ...lines].sort(
    (left, right) => left.number - right.number,
  );
  const text: string[] = [];
  const sections: Required<FreshnessDocumentWindow>["sections"] = [];
  let next = 1;
  for (const line of carried) {
    const last = sections.at(-1);
    if (line.number > next) text.push(FRESHNESS_OMITTED_LINES);
    if (last !== undefined && line.number === last.endLine + 1) last.endLine = line.number;
    else sections.push({ startLine: line.number, endLine: line.number });
    text.push(line.text);
    next = line.number + 1;
  }
  const windowLast = parts.parts.at(-1)?.at(-1);
  if (parts.continues || (windowLast !== undefined && windowLast.number >= next))
    text.push(FRESHNESS_OMITTED_LINES);
  return { text: text.join("\n"), sections };
}
