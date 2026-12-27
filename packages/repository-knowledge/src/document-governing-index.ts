import type { DecisionTaxonomy } from "@lervo/project";

import { archiveScopes, historicalDocumentMarker } from "./historical-documents.js";
import { relationNodeParts } from "./relation-web-model.js";
import type { RelationWeb } from "./relation-web.js";
import { repositoryScanPriority } from "./scan-priority.js";

/** Repository paths (files or directories) named by current canonical documents. */
export interface GoverningIndex {
  documents: string[];
  /** Referenced path → indexes into `documents`, each list sorted. */
  entries: Record<string, number[]>;
  /** Documents that reached the reference bound; they may govern more than recorded. */
  truncated: string[];
}

const MAXIMUM_DOCUMENTS_PER_PATH = 16;
const GOVERNING_ROLES = new Set(["instructions", "canonical_documents"]);

/**
 * ADR-0552 as a view of the relation web (ADR-0562, roadmap item 8): a current canonical document
 * governs the code and configuration paths it names. Only strong references count: Markdown links,
 * fenced file names, and inline code paths with an extension or a trailing slash. Historical
 * documents and roadmaps, which name paths as delivery evidence, govern nothing.
 */
export function governingIndexFromRelationWeb(web: RelationWeb): GoverningIndex {
  const documents = [...web.documents.values()]
    .filter(documentGoverns)
    .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  const entries = new Map<string, number[]>();
  const truncated: string[] = [];
  documents.forEach((document, index) => {
    if (document.truncated) truncated.push(document.path);
    for (const edge of document.edges) {
      if (
        edge.kind !== "links_to" &&
        !(edge.kind === "names_path" && edge.evidence.strength === "strong")
      )
        continue;
      const { kind, key } = relationNodeParts(edge.to);
      if (kind !== "path" || /\.mdx?$/iu.test(key)) continue;
      const list = entries.get(key) ?? [];
      entries.set(key, list);
      if (list.at(-1) !== index && list.length < MAXIMUM_DOCUMENTS_PER_PATH) list.push(index);
    }
  });
  return {
    documents: documents.map((document) => document.path),
    entries: Object.fromEntries(entries),
    truncated,
  };
}

/**
 * ADR-0552's one rule for which documents govern: a current instruction or canonical document
 * outside a roadmap. The index applies it to the relation web's documents.
 */
export function documentGoverns(document: {
  path: string;
  role: string;
  historical: boolean;
}): boolean {
  return (
    GOVERNING_ROLES.has(document.role) &&
    !document.historical &&
    !document.path.split("/").includes("roadmap")
  );
}

/**
 * The same rule over a document's current bytes, classified as the relation web classifies it, for
 * a document the index has not read yet (ADR-0862).
 */
export function documentGovernsNow(input: {
  path: string;
  content: string;
  taxonomy: DecisionTaxonomy;
}): boolean {
  return documentGoverns({
    path: input.path,
    role: repositoryScanPriority(input.path, input.taxonomy),
    historical:
      historicalDocumentMarker({
        path: input.path,
        content: input.content,
        archiveScopes: archiveScopes(input.taxonomy),
      }) !== null,
  });
}

/** What the index keeps at `key`; a folder may share its name with a member every object has. */
const entriesAt = ({ entries }: GoverningIndex, key: string): readonly number[] =>
  Object.hasOwn(entries, key) ? entries[key]! : [];

/** Documents governing a changed path: the path itself and every directory above it. */
export function governingDocumentsFor(index: GoverningIndex, path: string): string[] {
  const found = new Set<number>();
  const segments = path.split("/");
  for (let length = segments.length; length >= 1; length -= 1) {
    const prefix = segments.slice(0, length).join("/");
    for (const key of length === segments.length ? [prefix] : [prefix, `${prefix}/`])
      for (const entry of entriesAt(index, key)) found.add(entry);
  }
  return [...found].sort((left, right) => left - right).map((entry) => index.documents[entry]!);
}

/**
 * ADR-0852 §8: only the nearest level above `path` that a document names, the path itself first.
 * A convention that names `apps/` governs every file below it, so it would outweigh the document
 * that names the file; it counts only when nothing nearer is named. A level is a key with or
 * without its trailing slash.
 */
export function nearestGoverningDocumentsFor(index: GoverningIndex, path: string): string[] {
  return nearestGoverningLevelFor(index, path)?.documents ?? [];
}

/**
 * The nearest named level above `path`, the path itself first, with the documents that name it;
 * null when no level is named. ADR-0862 reads its `key` to tell a path its canon names from one
 * only a directory above it names.
 */
export function nearestGoverningLevelFor(
  index: GoverningIndex,
  path: string,
): { key: string; documents: string[] } | null {
  const segments = path.split("/");
  for (let length = segments.length; length >= 1; length -= 1) {
    const prefix = segments.slice(0, length).join("/");
    const found = new Set<number>([...entriesAt(index, prefix), ...entriesAt(index, `${prefix}/`)]);
    if (found.size > 0)
      return {
        key: prefix,
        documents: [...found].sort((l, r) => l - r).map((e) => index.documents[e]!),
      };
  }
  return null;
}

/**
 * ADR-1022: the documents that name the file itself, so each says what decides it. One that names
 * only a directory above it says where the file is (ADR-0903) and is left out.
 */
export function documentsNamingFile(index: GoverningIndex, path: string): string[] {
  const level = nearestGoverningLevelFor(index, path);
  return level?.key === path ? level.documents : [];
}
