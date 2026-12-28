// Pure: the lines of a stale document that its finding names, and the document windowed to them
// (ADR-0751). Besides relation suspicions and missing references, a line names a changed connected
// path when it writes that path, or one of its directories as a whole path. A finding from a
// connected path's change often has neither suspicion lines nor missing references, and without
// these lines its large document could only be carried whole.
import {
  freshnessReferenceMissing,
  sha256,
  type DocumentFreshnessFindingV1,
} from "@lervo/repository-knowledge";

import {
  freshnessDocumentWindow,
  type FreshnessDocumentWindow,
} from "./freshness-document-window.js";

/** A character that continues a repository path. */
const PATH_CHARACTER = /[\w.@/-]/u;

const withoutSlash = (path: string) => path.replace(/\/+$/u, "");

/** The directories of `path` with two or more segments, deepest first, without a trailing slash. */
function directoriesOf(path: string): string[] {
  const segments = withoutSlash(path).split("/");
  const directories: string[] = [];
  for (let count = segments.length - 1; count >= 2; count -= 1)
    directories.push(segments.slice(0, count).join("/"));
  return directories;
}

/** Whether `line` writes `directory`, with or without its trailing slash, as a whole path. */
function writesDirectory(line: string, directory: string): boolean {
  for (let at = line.indexOf(directory); at >= 0; at = line.indexOf(directory, at + 1)) {
    const before = at === 0 ? "" : line[at - 1]!;
    let end = at + directory.length;
    if (line[end] === "/") end += 1;
    const after = line[end] ?? "";
    if (!PATH_CHARACTER.test(before) && !PATH_CHARACTER.test(after)) return true;
  }
  return false;
}

/** The changed connected paths: each path, and the path it was renamed to. */
function changedPaths(finding: DocumentFreshnessFindingV1): string[] {
  return [
    ...new Set(
      finding.connectedPathChanges.flatMap((change) =>
        change.renamedTo === null ? [change.path] : [change.path, change.renamedTo],
      ),
    ),
  ];
}

/**
 * One-based lines of `text` that the finding names: its suspicion lines, its missing references,
 * the removed code names it states, the references whose target is a changed path or one of its
 * directories, and the lines that write a changed path or one of its directories of two or more
 * segments as a whole path.
 */
export function freshnessNamedLines(finding: DocumentFreshnessFindingV1, text: string): number[] {
  const named = new Set<number>([
    ...(finding.suspicions ?? []).map((suspicion) => suspicion.line),
    ...(finding.removedNames ?? []).map((item) => item.line),
    ...finding.references.filter(freshnessReferenceMissing).map((reference) => reference.line),
  ]);
  const paths = changedPaths(finding);
  const directories = [...new Set(paths.flatMap(directoriesOf))];
  const targets = new Set([...paths.map(withoutSlash), ...directories]);
  for (const reference of finding.references)
    if (targets.has(withoutSlash(reference.target))) named.add(reference.line);
  for (const [index, line] of text.split("\n").entries())
    if (
      paths.some((path) => line.includes(path)) ||
      directories.some((directory) => writesDirectory(line, directory))
    )
      named.add(index + 1);
  return [...named].filter((line) => line >= 1).sort((left, right) => left - right);
}

/**
 * The stale document as a freshness request carries it: whole, or, over `maximumDocumentBytes`,
 * windowed to the sections of the lines its finding names.
 */
export function freshnessFindingDocument(
  finding: DocumentFreshnessFindingV1,
  content: Buffer,
  maximumDocumentBytes = Number.POSITIVE_INFINITY,
): { path: string; hash: string } & FreshnessDocumentWindow {
  const text = content.toString("utf8");
  const window = freshnessDocumentWindow({
    text,
    lines: freshnessNamedLines(finding, text),
    maximumBytes: maximumDocumentBytes,
  });
  return { path: finding.documentPath, hash: sha256(content), ...window };
}
