// The documents of one checkout as the relation web takes them: read again when their file was
// written since the stored web, and kept from it otherwise.
import type { BigIntStats } from "node:fs";
import { lstat, readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";

import type { DecisionTaxonomy } from "@lervo/project";

import { fileStamp, fileStampRacy } from "./file-stamp.js";
import { documentLinksOf } from "./document-link-web.js";
import { LERVO_ROOT } from "./knowledge-store-migration-inventory.js";
import type { StoredDocumentLinks, StoredLinksByPath } from "./link-web-store.js";
import { relationContentHash } from "./relation-web-extraction.js";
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
  links: StoredLinksByPath;
}

/**
 * The stored document of a file that was not written since. A release that keeps no files may have
 * stored the document last, so both must name the same bytes, and so must its links. Another extractor version has to see
 * the text again.
 */
function keptDocument(path: string, stamp: string, stored: StoredRelationDocuments) {
  const file = stored.files.get(path);
  const extraction = stored.documents.get(path);
  const links = stored.links.get(path);
  return file?.stamp === stamp &&
    extraction?.contentHash === file.contentHash &&
    extraction.extractorVersion === RELATION_WEB_EXTRACTOR_VERSION &&
    links?.contentHash === file.contentHash
    ? { extraction, markedHistorical: file.markedHistorical, links }
    : null;
}

/** The documents of one checkout by their files' stats, before any text is read. */
interface DocumentFileStats {
  /** Every listed document, also one that no file is at now. */
  paths: readonly string[];
  /** Those a file of a readable size is at, in the order listed. */
  found: readonly { path: string; info: BigIntStats }[];
  /** The listed paths that are symbolic links. */
  links: ReadonlySet<string>;
}

async function statDocumentFiles(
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
  return { paths, found: stats.filter((item) => item !== null), links };
}

export interface RelationDocumentReadings {
  documents: RelationDocumentInput[];
  /** The Markdown links of each document. */
  links: Map<string, StoredDocumentLinks>;
  /** The stamps that vouch for what was read. */
  stamps: Map<string, string>;
  /** The paths whose rows can be wrong while Git sees no difference. */
  recheck: string[];
}

/**
 * The documents of `files` as a build of the relation web takes them, reading only those that
 * `stored` does not answer for at their stamp. A file gets no stamp when it changed too recently
 * for one to prove anything (`fileStampRacy`), or since its stat until it was read. `beganAt` is a
 * time no later than this call; null vouches for nothing. `recheck` are the documents without a
 * stamp, also when no file was there to read, and symbolic links.
 */
export async function readRelationDocuments(input: {
  root: string;
  files: readonly string[];
  taxonomy: DecisionTaxonomy;
  stored: StoredRelationDocuments;
  beganAt: Date | null;
}): Promise<RelationDocumentReadings> {
  const { root, taxonomy, beganAt } = input;
  const stats = await statDocumentFiles(root, input.files);
  const stamps = new Map<string, string>();
  const read = await Promise.all(
    stats.found.map(async ({ path, info }) => {
      const role = repositoryScanPriority(path, taxonomy);
      const file = resolve(root, path);
      const stamp = fileStamp(info);
      const kept = keptDocument(path, stamp, input.stored);
      if (kept !== null) {
        stamps.set(path, stamp);
        const { links, ...document } = kept;
        return { document: { path, role, kept: document }, links };
      }
      const content = await readFile(file, "utf8");
      if (beganAt !== null && !fileStampRacy(info, beganAt.getTime())) {
        const after = await documentStat(file, () => {});
        if (after !== null && fileStamp(after) === stamp) stamps.set(path, stamp);
      }
      const links = {
        contentHash: relationContentHash(content),
        links: documentLinksOf({ path, content }),
      };
      return { document: { path, role, content }, links };
    }),
  );
  return {
    documents: read.map(({ document }) => document),
    links: new Map(read.map(({ document, links }) => [document.path, links])),
    stamps,
    recheck: stats.paths.filter((path) => stats.links.has(path) || !stamps.has(path)),
  };
}
