/**
 * ADR-0876: the documentation bound measures what a document's authors wrote. Its `Amended by`
 * and `Superseded in part by` header lines point back at facts the declaring records already
 * hold, and they grow with every later amendment, so they are not counted; neither are the blank
 * lines that separate header lines. A record never has to be split to receive its back-links.
 */
export const defaultDocumentBound = { bytes: 16_384, lines: 240 };

/** The header ends at the first section heading, or at the header-grammar limit of 80 lines. */
const MAXIMUM_HEADER_LINES = 80;
const sectionHeadingPattern = /^\s{0,3}#{2,6}\s/u;
const reverseLinePattern = /^\s{0,8}(?:[-*]\s+)?(?:Amended by|Superseded in part by):/u;

/** The bytes and lines the documentation bound counts. */
export function boundedDocumentSize(content) {
  if (content === "") return { bytes: 0, lines: 0 };
  const lines = content.split(/\r?\n/u);
  const eolBytes = content.includes("\r\n") ? 2 : 1;
  let bytes = Buffer.byteLength(content, "utf8");
  let count = lines.length;
  const headerEnd = Math.min(lines.length - 1, MAXIMUM_HEADER_LINES);
  for (let index = 0; index < headerEnd; index++) {
    const line = lines[index];
    if (sectionHeadingPattern.test(line)) break;
    if (line.trim() !== "" && !reverseLinePattern.test(line)) continue;
    bytes -= Buffer.byteLength(line, "utf8") + eolBytes;
    count--;
  }
  return { bytes, lines: count };
}
