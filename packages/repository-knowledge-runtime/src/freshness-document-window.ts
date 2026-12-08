// Pure: which lines of a large stale document a freshness call carries. A document over its byte
// share goes to the provider as the sections that hold the lines the finding names, so the call
// stays within the candidate's token budget; hunks still anchor against the whole document.

/** One-based, inclusive line range of the document that the windowed text carries. */
export interface FreshnessDocumentSection {
  startLine: number;
  endLine: number;
}

export interface FreshnessDocumentWindow {
  text: string;
  /** Absent when `text` is the whole document. */
  sections?: FreshnessDocumentSection[];
}

export const FRESHNESS_OMITTED_LINES = "[lines omitted]";
const NEARBY_LINES = 12;

interface Range {
  start: number;
  end: number;
}

/** Zero-based heading lines outside fenced code blocks. */
export function freshnessHeadingLines(lines: readonly string[]): number[] {
  const headings: number[] = [];
  let fence: string | null = null;
  for (const [index, line] of lines.entries()) {
    const marker = /^\s{0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (marker !== undefined) {
      if (fence === null) fence = marker[0]!;
      else if (marker[0] === fence) fence = null;
      continue;
    }
    if (fence === null && /^#{1,6}\s/u.test(line)) headings.push(index);
  }
  return headings;
}

/** The heading section around `line`: from its heading to the line before the next heading. */
function section(line: number, headings: readonly number[], count: number): Range {
  const start = headings.filter((heading) => heading <= line).at(-1) ?? 0;
  const next = headings.find((heading) => heading > line);
  return { start, end: (next ?? count) - 1 };
}

/** The blank-line block around `line`, at most `NEARBY_LINES` lines on each side. */
function block(line: number, lines: readonly string[]): Range {
  let start = line;
  while (start > 0 && line - start < NEARBY_LINES && lines[start - 1]!.trim() !== "") start -= 1;
  let end = line;
  while (end < lines.length - 1 && end - line < NEARBY_LINES && lines[end + 1]!.trim() !== "")
    end += 1;
  return { start, end };
}

function merge(ranges: readonly Range[]): Range[] {
  const merged: Range[] = [];
  for (const range of [...ranges].sort((left, right) => left.start - right.start)) {
    const last = merged.at(-1);
    if (last !== undefined && range.start <= last.end + 1) last.end = Math.max(last.end, range.end);
    else merged.push({ ...range });
  }
  return merged;
}

function render(lines: readonly string[], ranges: readonly Range[]): string {
  const parts: string[] = [];
  let next = 0;
  for (const range of ranges) {
    if (range.start > next) parts.push(FRESHNESS_OMITTED_LINES);
    parts.push(...lines.slice(range.start, range.end + 1));
    next = range.end + 1;
  }
  if (next < lines.length) parts.push(FRESHNESS_OMITTED_LINES);
  return parts.join("\n");
}

/**
 * The document text a call carries within `maximumBytes`. A document within the bound, or one
 * whose finding names no line, is carried whole; the caller's request bound then decides. Larger
 * documents carry the first heading and the heading section of each named line, each narrowed to
 * its blank-line block when the sections together are over the bound. When even the blocks are
 * over the bound the blocks are carried, and the caller's request bound decides.
 */
export function freshnessDocumentWindow(input: {
  text: string;
  /** One-based lines the finding names; lines outside the document are ignored. */
  lines: readonly number[];
  maximumBytes: number;
}): FreshnessDocumentWindow {
  if (Buffer.byteLength(input.text, "utf8") <= input.maximumBytes) return { text: input.text };
  const lines = input.text.split("\n");
  const named = [...new Set(input.lines)]
    .filter((line) => line >= 1 && line <= lines.length)
    .map((line) => line - 1);
  if (named.length === 0) return { text: input.text };
  const headings = freshnessHeadingLines(lines);
  const title: Range[] =
    headings[0] === undefined ? [] : [{ start: headings[0], end: headings[0] }];
  const window = (ranges: Range[]): FreshnessDocumentWindow => ({
    text: render(lines, ranges),
    sections: ranges.map((range) => ({ startLine: range.start + 1, endLine: range.end + 1 })),
  });
  const sections = window(
    merge([...title, ...named.map((line) => section(line, headings, lines.length))]),
  );
  if (Buffer.byteLength(sections.text, "utf8") <= input.maximumBytes) return sections;
  return window(merge([...title, ...named.map((line) => block(line, lines))]));
}
