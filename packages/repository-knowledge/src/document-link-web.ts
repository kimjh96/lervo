import { extractDocumentReferences, MAXIMUM_DOCUMENT_REFERENCES } from "./document-references.js";
import { historicalTextMarker, inArchiveScope } from "./historical-documents.js";

/** What the link web takes from one document's text; the path and the text alone decide it. */
export interface DocumentLinks {
  /** The marker the text itself carries; the archive scope follows from the path and the layout. */
  markedHistorical: boolean;
  /** Bounded, in first-occurrence order. */
  links: readonly { line: number; target: string }[];
}

export interface DocumentLinkWebInput {
  documents: ReadonlyMap<string, DocumentLinks>;
  /** Tracked file and directory paths, for resolving link targets. */
  trackedPaths: ReadonlySet<string>;
  /** Paths whose documents need inbound links, such as decisions and specifications. */
  canonical: (path: string) => boolean;
  archiveScopes: readonly string[];
}

export interface DocumentLinkWeb {
  documentCount: number;
  linkCount: number;
  broken: { path: string; line: number; target: string }[];
  /** Current canonical documents that no other document links to. */
  orphans: string[];
  /** Documents whose links reached the extraction bound; findings may be incomplete. */
  truncated: string[];
}

export function documentLinksOf(document: { path: string; content: string }): DocumentLinks {
  return {
    markedHistorical: historicalTextMarker(document.content) !== null,
    links: extractDocumentReferences({ ...document, markdownLinksOnly: true }).map(
      ({ line, target }) => ({ line, target }),
    ),
  };
}

/**
 * ADR-0551: the deterministic link web over current Markdown. It reads no provider and writes
 * nothing; historical documents are frozen records, so they neither need nor give inbound links
 * and their broken links are not reported.
 */
export function buildDocumentLinkWeb(input: DocumentLinkWebInput): DocumentLinkWeb {
  const current = [...input.documents].filter(
    ([path, document]) => !document.markedHistorical && !inArchiveScope(path, input.archiveScopes),
  );
  const inbound = new Map<string, number>();
  const broken: DocumentLinkWeb["broken"] = [];
  const truncated: string[] = [];
  let linkCount = 0;
  for (const [path, { links }] of current) {
    // A document at the bound may hide further links, so the web reports it as incomplete.
    if (links.length >= MAXIMUM_DOCUMENT_REFERENCES) truncated.push(path);
    for (const { line, target } of links) {
      linkCount += 1;
      if (!input.trackedPaths.has(target)) broken.push({ path, line, target });
      else if (target !== path) inbound.set(target, (inbound.get(target) ?? 0) + 1);
    }
  }
  const orphans = current
    .map(([path]) => path)
    .filter((path) => input.canonical(path) && (inbound.get(path) ?? 0) === 0);
  const byPath = (left: { path: string }, right: { path: string }) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
  return {
    truncated: truncated.sort(),
    documentCount: current.length,
    linkCount,
    broken: broken.sort(byPath),
    orphans: orphans.sort(),
  };
}
