// What Claude Code's Read, Grep, and Glob calls counted, as the tool line shows it (ADE
// session-host protocol, "Tool detail": counts state what the provider reported). Each count comes
// from Claude Code's structured result; an unknown count stays absent rather than becoming 0.
import type { HostedToolCounts } from "@lervo/adapter-contract";

export type Fields = Record<string, unknown>;

export function fields(value: unknown): Fields | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Fields)
    : undefined;
}

export function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function positive(value: unknown): number | undefined {
  const known = count(value);
  return known === undefined || known === 0 ? undefined : known;
}

/**
 * Claude Code's notices in place of results, which no count includes: a search that found nothing,
 * a search's summary, its listing limit or pagination, and a read it skipped because the file had not changed.
 */
const NOTICES: readonly RegExp[] = [
  /^No (files|matches) found/u,
  /^Found \d+ (files?|lines?|matches?|total occurrences?)/u,
  /^\(Showing \d+ of \d+ matching files/u,
  /^\(Results are truncated/u,
  /^\[Showing results with pagination = /u,
  /^Wasted call — file unchanged/u,
  /^File unchanged since last read/u,
];

/**
 * Output lines without Claude Code's notices, and without its `<system-reminder>` blocks, such as
 * the warning about an empty file or an offset past the end.
 */
export function resultLines(output: readonly string[]): string[] {
  const kept: string[] = [];
  let reminder = false;
  for (const line of output) {
    if (line.trimStart().startsWith("<system-reminder>")) reminder = true;
    if (!reminder && !NOTICES.some((notice) => notice.test(line))) kept.push(line);
    if (reminder && line.includes("</system-reminder>")) reminder = false;
  }
  // A notice follows an empty line, which goes with it.
  while (kept.at(-1)?.trim() === "") kept.pop();
  return kept;
}

/** Without a structured result, the lines the output listed, or no count when it listed none. */
function listed(lines: readonly string[], unit: "lines" | "files"): HostedToolCounts {
  return lines.length === 0 ? {} : { [unit]: lines.length };
}

/** A text read: the lines read, with the range and the file's length when it read only part. */
function textReadCounts(file: Fields): HostedToolCounts {
  const lines = count(file.numLines);
  const total = count(file.totalLines);
  const start = positive(file.startLine) ?? 1;
  if (lines === undefined) return {};
  // Claude Code's own rule: no content is an empty file when it has no lines or read some, and a
  // read past the end otherwise.
  if (file.content === "" && (total === 0 || lines >= 1)) return { lines: 0 };
  if (lines === 0 && total !== undefined && total > 0)
    return { lines: 0, startLine: start, totalLines: total };
  if (total !== undefined && (start > 1 || lines < total))
    return { lines, startLine: start, totalLines: total };
  return { lines };
}

/** What a Read call returned: text lines, or an image, a PDF, a notebook, or an unchanged file. */
export function claudeReadCounts(
  structured: Fields | undefined,
  output: readonly string[],
): HostedToolCounts {
  if (structured === undefined) return listed(resultLines(output), "lines");
  const file = fields(structured.file) ?? {};
  switch (structured.type) {
    case "text":
      return textReadCounts(file);
    case "image": {
      const size = fields(file.dimensions);
      const width = positive(size?.originalWidth);
      const height = positive(size?.originalHeight);
      return {
        kind: "image",
        ...(width === undefined || height === undefined ? {} : { width, height }),
      };
    }
    case "pdf":
      return { kind: "pdf" };
    case "notebook":
      return Array.isArray(file.cells)
        ? { kind: "notebook", cells: file.cells.length }
        : { kind: "notebook" };
    case "file_unchanged":
      return { kind: "unchanged" };
    default:
      // An older result names no type; its file still says what lines it read.
      return structured.type === undefined ? textReadCounts(file) : {};
  }
}

/**
 * What a Grep call found, by its output mode: every file that matched, even past a limit; the
 * output's lines, with their total when a limit or an offset cut them; or matches and their files.
 */
export function claudeGrepCounts(
  structured: Fields | undefined,
  mode: string,
  lines: readonly string[],
): HostedToolCounts {
  if (structured === undefined) return listed(lines, mode === "content" ? "lines" : "files");
  if (mode === "content") {
    const shown = count(structured.numLines);
    const total = count(structured.totalLines);
    if (shown === undefined) return {};
    if (shown === 0 && (total === undefined || total === 0)) return { matches: 0 };
    return total !== undefined && total > shown
      ? { lines: shown, totalLines: total }
      : { lines: shown };
  }
  if (mode === "count") {
    const matches = count(structured.numMatches);
    const files = count(structured.numFiles);
    if (matches === undefined) return {};
    return matches === 0 || files === undefined ? { matches } : { matches, files };
  }
  const files = count(structured.totalFiles) ?? count(structured.numFiles);
  return files === undefined ? {} : { files };
}

/** What a Glob call found: every file when the count is complete, or the files it listed. */
export function claudeGlobCounts(
  structured: Fields | undefined,
  lines: readonly string[],
): HostedToolCounts {
  if (structured === undefined) return listed(lines, "files");
  const listedFiles = count(structured.numFiles);
  const total = count(structured.totalMatches);
  if (total !== undefined && structured.countIsComplete !== false) return { files: total };
  if (listedFiles === undefined) return {};
  return structured.truncated === true
    ? { files: listedFiles, complete: false }
    : { files: listedFiles };
}
