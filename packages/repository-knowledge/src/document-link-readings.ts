// The Markdown links of a checkout's documents, kept in the relation web store so that only the
// documents written since are read again.
import { resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";

import { documentLinksOf, type DocumentLinks } from "./document-link-web.js";
import { fileStamp } from "./file-stamp.js";
import {
  readDocumentFiles,
  statDocumentFiles,
  type DocumentFileStats,
} from "./relation-web-documents.js";
import { relationContentHash } from "./relation-web-extraction.js";
import { repositoryTrackedFiles } from "./relation-web-git-change.js";
import { RELATION_WEB_EXTRACTOR_VERSION } from "./relation-web-model.js";
import {
  documentFilesOf,
  updateRelationDocumentFiles,
  type RelationDocumentFile,
} from "./relation-web-store-files.js";
import { rows, text } from "./relation-web-store-rows.js";
import { readStoredRelationWeb } from "./relation-web-store-schema.js";
import { writeStoredRelationWeb } from "./relation-web-store-transaction.js";
import { RELATION_WEB_STATE_PATH } from "./relation-web-store.js";

interface DocumentLinkReading {
  contentHash: string;
  markedHistorical: boolean;
  /** The links as the store holds them; `linksOfDocuments` parses them. */
  linksJson: string;
}

/** The documents of a checkout by their files alone: no text and nothing stored was read. */
export interface DocumentLook {
  /** Every tracked file, and every untracked one that is not ignored. */
  files: readonly string[];
  stats: DocumentFileStats;
  /** Digest of every document's path and file stamp. */
  stampDigest: string;
}

export interface DocumentLinkReadings {
  /**
   * The digest a look has for as long as no document is written, added, or removed. Null when a
   * document's stamp does not vouch for the text that was read.
   */
  stampDigest: string | null;
  /** The documents, ordered by path. */
  documents: ReadonlyMap<string, DocumentLinkReading>;
  /** The documents whose text was read, with the stamp that vouches for it, or null for none. */
  read: ReadonlyMap<string, string | null>;
}

const stampDigestOf = (documents: readonly { path: string; stamp: string }[]) =>
  relationContentHash(documents.map(({ path, stamp }) => `${path}\0${stamp}\n`).join(""));

export async function lookAtDocuments(root: string): Promise<DocumentLook> {
  const files = await repositoryTrackedFiles(root);
  const stats = await statDocumentFiles(root, [...files].sort());
  const stampDigest = stampDigestOf(
    stats.found.map(({ path, info }) => ({ path, stamp: fileStamp(info) })),
  );
  return { files, stats, stampDigest };
}

/** What the store keeps of the documents, each with the stamp its file had. */
function keptReadings(root: string): Map<string, DocumentLinkReading & { stamp: string }> {
  const kept = readStoredRelationWeb(resolve(root, RELATION_WEB_STATE_PATH), (database) => {
    const files = documentFilesOf(rows(database, "SELECT * FROM document_files"));
    const found = new Map<string, DocumentLinkReading & { stamp: string }>();
    for (const row of rows(
      database,
      `SELECT path, content_hash, links FROM document_links WHERE extractor_version = ${RELATION_WEB_EXTRACTOR_VERSION}`,
    )) {
      const path = text(row, "path");
      const file = files.get(path);
      // Another refresh may have stored the file since, so both must name the same bytes.
      if (file === undefined || file.contentHash !== text(row, "content_hash")) continue;
      found.set(path, { ...file, linksJson: text(row, "links") });
    }
    return found;
  });
  return kept ?? new Map<string, DocumentLinkReading & { stamp: string }>();
}

/**
 * Reads the links of every document, without writing. A document whose file was not written since
 * its links were kept is not read. `beganAt` is a time no later than the look.
 */
export async function readDocumentLinks(
  look: DocumentLook,
  beganAt: Date,
): Promise<DocumentLinkReadings> {
  const stored = keptReadings(look.stats.root);
  const { documents, stamps } = await readDocumentFiles({
    stats: look.stats,
    keptAt: (path, stamp) => {
      const kept = stored.get(path);
      return kept?.stamp === stamp ? kept : null;
    },
    beganAt,
  });
  const read = new Map<string, string | null>();
  const readings = documents.map((document): [string, DocumentLinkReading] => {
    const { path } = document;
    if ("kept" in document) return [path, document.kept];
    read.set(path, stamps.get(path) ?? null);
    const contentHash = relationContentHash(document.content);
    const { markedHistorical, links } = documentLinksOf(document);
    return [path, { contentHash, markedHistorical, linksJson: JSON.stringify(links) }];
  });
  const vouched = documents.flatMap(({ path }) => {
    const stamp = stamps.get(path);
    return stamp === undefined ? [] : [{ path, stamp }];
  });
  const stampDigest = vouched.length === documents.length ? stampDigestOf(vouched) : null;
  return { stampDigest, documents: new Map(readings), read };
}

/**
 * The links of every document. Parsing them costs time for each document, and only building the web
 * needs them: the content hashes alone tell whether the last web still holds.
 */
export function linksOfDocuments(
  readings: DocumentLinkReadings,
): ReadonlyMap<string, DocumentLinks> {
  return new Map(
    [...readings.documents].map(([path, { markedHistorical, linksJson }]) => [
      path,
      { markedHistorical, links: JSON.parse(linksJson) as DocumentLinks["links"] },
    ]),
  );
}

function updateLinks(database: DatabaseSync, readings: DocumentLinkReadings): void {
  const replace = database.prepare("INSERT OR REPLACE INTO document_links VALUES (?, ?, ?, ?)");
  for (const path of readings.read.keys()) {
    const { contentHash, linksJson } = readings.documents.get(path)!;
    replace.run(path, contentHash, RELATION_WEB_EXTRACTOR_VERSION, linksJson);
  }
  const remove = database.prepare("DELETE FROM document_links WHERE path = ?");
  for (const row of rows(database, "SELECT path FROM document_links")) {
    const path = text(row, "path");
    if (!readings.documents.has(path)) remove.run(path);
  }
}

/**
 * Keeps what was read, so the next reading leaves those documents out. Only a stored relation web
 * can hold it: a store made here would pass for the web of a checkout without documents. Failing
 * costs the next reading its time and no answer, so it is returned, never thrown: the reason, or
 * null when the links are kept.
 */
export function keepDocumentLinks(root: string, readings: DocumentLinkReadings): string | null {
  const store = resolve(root, RELATION_WEB_STATE_PATH);
  if (readStoredRelationWeb(store, () => true) === null) return "no relation web is stored";
  const files = new Map<string, RelationDocumentFile>();
  for (const [path, stamp] of readings.read) {
    const { contentHash, markedHistorical } = readings.documents.get(path)!;
    if (stamp !== null) files.set(path, { stamp, contentHash, markedHistorical });
  }
  try {
    writeStoredRelationWeb(store, (database) => {
      updateLinks(database, readings);
      updateRelationDocumentFiles(database, files, [...readings.read.keys()]);
    });
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}
