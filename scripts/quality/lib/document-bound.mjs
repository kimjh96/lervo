/**
 * ADR-0876: the documentation bound measures what a document's authors wrote. The links of its
 * `Amended by` and `Superseded in part by` header lines point back at facts the declaring records
 * already hold, and they grow with every later amendment, so they are not counted. Text an author
 * wrote on such a line is. A record never has to be split to receive its back-links.
 */
const defaultDocumentBound = { bytes: 16_384, lines: 240 };
const documentBounds = new Map([
  ["README.md", { bytes: 12_288, lines: 160 }],
  ["AGENTS.md", { bytes: 8_192, lines: 120 }],
  ["CLAUDE.md", { bytes: 2_048, lines: 40 }],
]);

/** The header ends at the first section heading, or at the header-grammar limit of 80 lines. */
const MAXIMUM_HEADER_LINES = 80;
const sectionHeadingPattern = /^\s{0,3}#{2,6}\s/u;
const amendedPattern = /^\s{0,8}(?:[-*]\s+)?Amended by:/u;
const supersededPartPattern = /^\s{0,8}(?:[-*]\s+)?Superseded in part by:/u;
/** What `planReverseHeaderEdit` writes for one record; a part label has at most 120 characters. */
const amendedLinkPattern = /\[ADR-\d+\]\([^()\s]+\)/gu;
const supersededPartLinkPattern = /\[ADR-\d+\]\([^()\s]+\)(?: \([^()]{1,120}\))?/gu;

/** The first header line, after optional front matter of at most 64 lines, as the grammar reads it. */
function headerStart(lines) {
  if (lines[0].replace(/^\uFEFF/u, "").trim() !== "---") return 0;
  const end = lines.findIndex((line, index) => index > 0 && /^(?:---|\.\.\.)\s*$/u.test(line));
  return end > 0 && end <= 64 ? end + 1 : 0;
}

/** A reverse line's text without its links, or null when the line is not a reverse line. */
function authoredReverseText(line) {
  if (amendedPattern.test(line)) return line.replace(amendedLinkPattern, "");
  if (supersededPartPattern.test(line)) return line.replace(supersededPartLinkPattern, "");
  return null;
}

/** Only the key and the separators between links are left. */
function onlyLinks(authored) {
  return /^[\s,]*$/u.test(authored.slice(authored.indexOf(":") + 1));
}

/** The bytes and lines the documentation bound counts. */
export function boundedDocumentSize(content) {
  if (content === "") return { bytes: 0, lines: 0 };
  const lines = content.split(/\r?\n/u);
  const eolBytes = content.includes("\r\n") ? 2 : 1;
  let bytes = Buffer.byteLength(content, "utf8");
  let count = lines.length;
  const omitLine = (line) => {
    bytes -= Buffer.byteLength(line, "utf8") + eolBytes;
    count--;
  };
  const start = headerStart(lines);
  const headerEnd = Math.min(lines.length - 1, start + MAXIMUM_HEADER_LINES);
  for (let index = start; index < headerEnd; index++) {
    const line = lines[index];
    if (sectionHeadingPattern.test(line)) break;
    const authored = authoredReverseText(line);
    if (authored === null) continue;
    if (!onlyLinks(authored)) {
      bytes -= Buffer.byteLength(line, "utf8") - Buffer.byteLength(authored, "utf8");
      continue;
    }
    omitLine(line);
    // The planner writes one blank line before its lines where the header style changes.
    if (index > start && lines[index - 1].trim() === "") omitLine(lines[index - 1]);
  }
  return { bytes, lines: count };
}

/** The documentation check's failures for one document's size. */
export function documentBoundFailures(document, content) {
  const bounds = documentBounds.get(document) ?? defaultDocumentBound;
  const size = boundedDocumentSize(content);
  const failures = [];
  if (size.bytes > bounds.bytes)
    failures.push(
      `${document}: ${size.bytes} bytes exceeds the ${bounds.bytes}-byte document bound; split independent concerns.`,
    );
  if (size.lines > bounds.lines)
    failures.push(
      `${document}: ${size.lines} lines exceeds the ${bounds.lines}-line document bound; split independent concerns.`,
    );
  return failures;
}
