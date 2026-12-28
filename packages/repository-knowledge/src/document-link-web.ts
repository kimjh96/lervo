import { posix } from "node:path";

import { extractDocumentReferences, MAXIMUM_DOCUMENT_REFERENCES } from "./document-references.js";
import type { RepositoryScanPriorityClass } from "./types.js";

export interface DocumentLink {
  line: number;
  target: string;
}

/** What the link web takes from one document. */
export interface LinkedDocument {
  role: string;
  historical: boolean;
  /** Bounded, in first-occurrence order (`documentLinksOf`). */
  links: readonly DocumentLink[];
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

export const documentLinksOf = (document: { path: string; content: string }): DocumentLink[] =>
  extractDocumentReferences({ ...document, markdownLinksOnly: true }).map(({ line, target }) => ({
    line,
    target,
  }));

/** The role of decisions and specifications, which a reader has to find from another document. */
const LINKED_ROLE: RepositoryScanPriorityClass = "canonical_documents";
/** The entry documents of a folder, by lowercase name: its reader starts there. */
const ENTRY_DOCUMENT_NAMES: ReadonlySet<string> = new Set(["readme", "index"]);

/** Root documents and a folder's entry are reached from outside the documents. */
const needsInboundLink = (path: string, role: string): boolean =>
  role === LINKED_ROLE &&
  path.includes("/") &&
  !ENTRY_DOCUMENT_NAMES.has(posix.parse(path).name.toLowerCase());

/**
 * ADR-0551: the deterministic link web over current Markdown. It reads no provider and writes
 * nothing; historical documents are frozen records, so they neither need nor give inbound links
 * and their broken links are not reported. `exists` answers for tracked files and directories.
 */
export function buildDocumentLinkWeb(input: {
  documents: ReadonlyMap<string, LinkedDocument>;
  exists: (path: string) => boolean;
}): DocumentLinkWeb {
  const current = [...input.documents].filter(([, document]) => !document.historical);
  const inbound = new Set<string>();
  const broken: DocumentLinkWeb["broken"] = [];
  const truncated: string[] = [];
  let linkCount = 0;
  for (const [path, { links }] of current) {
    // A document at the bound may hide further links, so the web reports it as incomplete.
    if (links.length >= MAXIMUM_DOCUMENT_REFERENCES) truncated.push(path);
    for (const { line, target } of links) {
      linkCount += 1;
      if (!input.exists(target)) broken.push({ path, line, target });
      else if (target !== path) inbound.add(target);
    }
  }
  const orphans = current.flatMap(([path, { role }]) =>
    needsInboundLink(path, role) && !inbound.has(path) ? [path] : [],
  );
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
