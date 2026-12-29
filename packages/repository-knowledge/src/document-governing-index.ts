import type { DecisionTaxonomy } from "@lervo/project";

import { documentFreshnessRecord } from "./document-freshness-kind.js";
import { archiveScopes, historicalDocumentMarker } from "./historical-documents.js";
import {
  relationNodeParts,
  type RelationDocument,
  type RelationEdge,
} from "./relation-web-model.js";
import type { RelationWebDocuments } from "./relation-web.js";
import { repositoryScanPriority } from "./scan-priority.js";

/**
 * Why a document that names a path does not govern it (ADR-1023):
 *
 * - `historical`: the ADR-0464 classifier says it is no longer current.
 * - `roadmap`: it names a path as delivery evidence, not as a rule over it.
 * - `record`: it stands under a declared record root and says what was seen on its date.
 * - `skill`: a skill reaches the agent as a skill, not as a document.
 * - `path_full`: the path already has as many governing documents as the index keeps for one path.
 */
export type GoverningExclusion = "historical" | "roadmap" | "record" | "skill" | "path_full";

/** The documents one reason leaves out at one path: their exact count and the first few. */
export interface LeftOutDocuments {
  count: number;
  /** Indexes into the left-out documents, in path order. */
  documents: number[];
}

/** Repository paths (files or directories) named by current documents. */
export interface GoverningIndex {
  /** Declared canon first, then every other governing document, each part in path order. */
  documents: string[];
  /** Referenced path → indexes into `documents`, each list sorted. */
  entries: Record<string, number[]>;
  /** Documents that reached the reference bound; they may govern more than recorded. */
  truncated: string[];
  /** Referenced path → what names it and does not govern it; absent in an index before ADR-1023. */
  leftOut?: {
    documents: string[];
    entries: Record<string, Partial<Record<GoverningExclusion, LeftOutDocuments>>>;
  };
}

const MAXIMUM_DOCUMENTS_PER_PATH = 16;
const MAXIMUM_LEFT_OUT_NAMED = 2;
const DECLARED_CANON_ROLES = new Set(["instructions", "canonical_documents"]);
const SKILL_ROLE = "portable_skills";
const ROADMAP_FOLDER = "roadmap";

/**
 * ADR-0552 as a view of the relation web (ADR-0562, roadmap item 8): a current document governs
 * the code and configuration paths it names, wherever it stands (ADR-1023). Only strong references
 * count: Markdown links, fenced file names, and inline code paths with an extension or a trailing
 * slash. A document that is left out is kept beside the index with its reason.
 */
export function governingIndexFromRelationWeb(
  web: RelationWebDocuments,
  recordRoots: readonly string[],
): GoverningIndex {
  const inPathOrder = [...web.documents.values()].sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
  const governing = inPathOrder.filter((item) => governingExclusion(item, recordRoots) === null);
  const documents = [
    ...governing.filter((item) => DECLARED_CANON_ROLES.has(item.role)),
    ...governing.filter((item) => !DECLARED_CANON_ROLES.has(item.role)),
  ];
  const entries = new Map<string, number[]>();
  const leftOut = leftOutCollector();
  documents.forEach((document, index) => {
    for (const key of codePathsNamedBy(document)) {
      const list = entries.get(key) ?? [];
      entries.set(key, list);
      if (list.length < MAXIMUM_DOCUMENTS_PER_PATH) list.push(index);
      else leftOut.add(key, document.path, "path_full");
    }
  });
  for (const document of inPathOrder) {
    const reason = governingExclusion(document, recordRoots);
    if (reason !== null)
      for (const key of codePathsNamedBy(document)) leftOut.add(key, document.path, reason);
  }
  return {
    documents: documents.map((document) => document.path),
    entries: Object.fromEntries(entries),
    truncated: documents.filter((document) => document.truncated).map((document) => document.path),
    leftOut: leftOut.value(),
  };
}

/** Each path other than Markdown the document names by a strong reference, once. */
function codePathsNamedBy(document: RelationDocument): Set<string> {
  const paths = new Set<string>();
  for (const edge of document.edges)
    if (namesCodePath(edge)) paths.add(relationNodeParts(edge.to).key);
  return paths;
}

/** Whether an edge names a path other than Markdown by a strong reference. */
export function namesCodePath(edge: RelationEdge): boolean {
  if (
    edge.kind !== "links_to" &&
    !(edge.kind === "names_path" && edge.evidence.strength === "strong")
  )
    return false;
  const { kind, key } = relationNodeParts(edge.to);
  return kind === "path" && !/\.mdx?$/iu.test(key);
}

function leftOutCollector() {
  const documents: string[] = [];
  const entries = new Map<string, Partial<Record<GoverningExclusion, LeftOutDocuments>>>();
  const positions = new Map<string, number>();
  const position = (path: string): number => {
    const known = positions.get(path);
    if (known !== undefined) return known;
    positions.set(path, documents.length);
    return documents.push(path) - 1;
  };
  return {
    value: (): NonNullable<GoverningIndex["leftOut"]> => ({
      documents,
      entries: Object.fromEntries(entries),
    }),
    add(key: string, document: string, reason: GoverningExclusion): void {
      const reasons = entries.get(key) ?? {};
      entries.set(key, reasons);
      const kept = (reasons[reason] ??= { count: 0, documents: [] });
      kept.count += 1;
      if (kept.documents.length < MAXIMUM_LEFT_OUT_NAMED) kept.documents.push(position(document));
    },
  };
}

/**
 * The one rule for which documents govern: a current document does, unless this names a reason.
 * A folder decides only where the repository declared what the folder holds: declared canon governs
 * even under a record root, as decision records do, and a document in no declared folder is not
 * left out for that (ADR-1023).
 */
export function governingExclusion(
  document: { path: string; role: string; historical: boolean },
  recordRoots: readonly string[],
): GoverningExclusion | null {
  if (document.historical) return "historical";
  if (document.path.split("/").includes(ROADMAP_FOLDER)) return "roadmap";
  if (DECLARED_CANON_ROLES.has(document.role)) return null;
  if (document.role === SKILL_ROLE) return "skill";
  return documentFreshnessRecord(document.path, recordRoots) ? "record" : null;
}

/**
 * The same rule over a document's current bytes, classified as the relation web classifies it, for
 * a document the index has not read yet (ADR-0862).
 */
export function documentGovernsNow(input: {
  path: string;
  content: string;
  taxonomy: DecisionTaxonomy;
  recordRoots: readonly string[];
}): boolean {
  return (
    governingExclusion(
      {
        path: input.path,
        role: repositoryScanPriority(input.path, input.taxonomy),
        historical:
          historicalDocumentMarker({
            path: input.path,
            content: input.content,
            archiveScopes: archiveScopes(input.taxonomy),
          }) !== null,
      },
      input.recordRoots,
    ) === null
  );
}

/** What names the file itself and does not govern it, by reason (ADR-1023). */
export function documentsLeftOutAt(
  index: GoverningIndex,
  path: string,
): { reason: GoverningExclusion; count: number; documents: string[] }[] {
  const { leftOut } = index;
  if (leftOut === undefined || !Object.hasOwn(leftOut.entries, path)) return [];
  return Object.entries(leftOut.entries[path]!).map(([reason, kept]) => ({
    reason: reason as GoverningExclusion,
    count: kept.count,
    documents: kept.documents.map((entry) => leftOut.documents[entry]!),
  }));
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
