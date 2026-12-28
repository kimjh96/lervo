// The documents of one checkout as the relation web takes them: read again when their file was
// written since the stored web, and kept from it otherwise.
import type { BigIntStats } from "node:fs";
import { lstat, readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";

import type { DecisionTaxonomy } from "@lervo/project";

import { fileStamp, fileStampRacy } from "./file-stamp.js";
import { LERVO_ROOT } from "./knowledge-store-migration-inventory.js";
import { RELATION_WEB_EXTRACTOR_VERSION, type RelationDocument } from "./relation-web-model.js";
import type { RelationDocumentFile } from "./relation-web-store-files.js";
import type { RelationDocumentInput } from "./relation-web.js";
import { repositoryScanPriority } from "./scan-priority.js";

const MAXIMUM_DOCUMENT_BYTES = 1024 * 1024;

/** The documents the relation web reads: Markdown outside Lervo's own `.lervo/` tree. */
export function relationWebReadsDocument(path: string): boolean {
  return /\.mdx?$/iu.test(path) && !path.startsWith(LERVO_ROOT);
}

/** What a stat fails with when no file is at the path: nothing there, or a link that leads to itself. */
const NO_FILE_CODES: readonly string[] = ["ENOENT", "ENOTDIR", "ELOOP"];

/**
 * The file's stat, a link's being that of the file it names, or null for a listed path no file has
 * now. Any other failure is the caller's.
 */
async function documentStat(file: string, onLink: () => void) {
  try {
    const own = await lstat(file, { bigint: true });
    if (!own.isSymbolicLink()) return own;
    onLink();
    return await stat(file, { bigint: true });
  } catch (error) {
    if (NO_FILE_CODES.includes((error as NodeJS.ErrnoException).code ?? "")) return null;
    throw error;
  }
}

/** What an earlier build stored: its documents, and the files it read them from. */
export interface StoredRelationDocuments {
  documents: ReadonlyMap<string, RelationDocument>;
  files: ReadonlyMap<string, RelationDocumentFile>;
}

/**
 * The stored document of a file that was not written since. A release that keeps no files may have
 * stored the document last, so both must name the same bytes. Another extractor version has to see
 * the text again.
 */
function keptDocument(path: string, stamp: string, stored: StoredRelationDocuments) {
  const file = stored.files.get(path);
  const extraction = stored.documents.get(path);
  return file?.stamp === stamp &&
    extraction?.contentHash === file.contentHash &&
    extraction.extractorVersion === RELATION_WEB_EXTRACTOR_VERSION
    ? { extraction, markedHistorical: file.markedHistorical }
    : null;
}

/** The documents of one checkout by their files' stats, before any text is read. */
export interface DocumentFileStats {
  root: string;
  /** Every listed document, also one that no file is at now. */
  paths: readonly string[];
  /** Those a file of a readable size is at, in the order listed. */
  found: readonly { path: string; info: BigIntStats }[];
  /** The listed paths that are symbolic links. */
  links: ReadonlySet<string>;
}

export async function statDocumentFiles(
  root: string,
  files: readonly string[],
): Promise<DocumentFileStats> {
  const links = new Set<string>();
  const paths = files.filter(relationWebReadsDocument);
  const stats = await Promise.all(
    paths.map(async (path) => {
      const info = await documentStat(resolve(root, path), () => links.add(path));
      return info !== null && info.isFile() && info.size <= MAXIMUM_DOCUMENT_BYTES
        ? { path, info }
        : null;
    }),
  );
  return { root, paths, found: stats.filter((item) => item !== null), links };
}

/** A document whose file was not written since it was kept, or its text now. */
export type DocumentFileReading<Kept> = { path: string } & ({ kept: Kept } | { content: string });

/**
 * Every document of `stats`, reading only those `keptAt` does not answer for at their stamp, and the
 * stamps that vouch for what was read. A file gets none when it changed too recently for a stamp to
 * prove anything (`fileStampRacy`), or since its stat until it was read. `beganAt` is a time no later
 * than the stats; null vouches for nothing. `recheck` are the paths whose rows can be wrong while Git
 * sees no difference: those without a stamp, also when no file was there to read, and symbolic links.
 */
export async function readDocumentFiles<Kept>(input: {
  stats: DocumentFileStats;
  keptAt: (path: string, stamp: string) => Kept | null;
  beganAt: Date | null;
}): Promise<{
  documents: DocumentFileReading<Kept>[];
  stamps: Map<string, string>;
  recheck: string[];
}> {
  const { stats, beganAt } = input;
  const stamps = new Map<string, string>();
  const documents = await Promise.all(
    stats.found.map(async ({ path, info }): Promise<DocumentFileReading<Kept>> => {
      const file = resolve(stats.root, path);
      const stamp = fileStamp(info);
      const kept = input.keptAt(path, stamp);
      if (kept !== null) {
        stamps.set(path, stamp);
        return { path, kept };
      }
      const content = await readFile(file, "utf8");
      if (beganAt !== null && !fileStampRacy(info, beganAt.getTime())) {
        const after = await documentStat(file, () => {});
        if (after !== null && fileStamp(after) === stamp) stamps.set(path, stamp);
      }
      return { path, content };
    }),
  );
  const recheck = stats.paths.filter((path) => stats.links.has(path) || !stamps.has(path));
  return { documents, stamps, recheck };
}

/** The documents of `files` as a build of the relation web takes them (`readDocumentFiles`). */
export async function readRelationDocuments(input: {
  root: string;
  files: readonly string[];
  taxonomy: DecisionTaxonomy;
  stored: StoredRelationDocuments;
  beganAt: Date | null;
}): Promise<{
  documents: RelationDocumentInput[];
  stamps: Map<string, string>;
  recheck: string[];
}> {
  const read = await readDocumentFiles({
    stats: await statDocumentFiles(input.root, input.files),
    keptAt: (path, stamp) => keptDocument(path, stamp, input.stored),
    beganAt: input.beganAt,
  });
  return {
    ...read,
    documents: read.documents.map((document) => ({
      ...document,
      role: repositoryScanPriority(document.path, input.taxonomy),
    })),
  };
}
