// What the bytes of each document's file held at one stat stamp, so a later build decides a file
// that was not written since without reading it.
import type { DatabaseSync } from "node:sqlite";

import { integer, rows, text, type Row } from "./relation-web-store-rows.js";
import { readStoredRelationWeb } from "./relation-web-store-schema.js";

/**
 * One file's content at one stamp (`file-stamp.ts`). It stays true whatever is written later: other
 * bytes have another stamp. `markedHistorical` is the marker the text itself carries; the archive
 * scope is not part of it, because the document layout can change while the file does not.
 */
export interface RelationDocumentFile {
  stamp: string;
  contentHash: string;
  markedHistorical: boolean;
}

/** The files of `document_files` rows. */
export function documentFilesOf(found: readonly Row[]): Map<string, RelationDocumentFile> {
  return new Map(
    found.map((row) => [
      text(row, "path"),
      {
        stamp: text(row, "stamp"),
        contentHash: text(row, "content_hash"),
        markedHistorical: integer(row, "marked_historical") === 1,
      },
    ]),
  );
}

/** The files a build may decide without reading them. A store that never kept any gives none. */
export function readRelationDocumentFiles(path: string): Map<string, RelationDocumentFile> {
  return (
    readStoredRelationWeb(path, (database) =>
      documentFilesOf(rows(database, "SELECT * FROM document_files")),
    ) ?? new Map<string, RelationDocumentFile>()
  );
}

const FILES_AT = "SELECT * FROM document_files WHERE path IN (SELECT value FROM json_each(?))";

/** The files at `paths` alone. */
export function relationDocumentFilesAt(
  database: DatabaseSync,
  paths: readonly string[],
): Map<string, RelationDocumentFile> {
  return documentFilesOf(rows(database, FILES_AT, paths));
}

/**
 * Makes the stored files equal `files`, writing only those that differ. With `paths`, only the rows
 * at those paths are read, and the others stay.
 */
export function updateRelationDocumentFiles(
  database: DatabaseSync,
  files: ReadonlyMap<string, RelationDocumentFile>,
  paths?: readonly string[],
): void {
  const found =
    paths === undefined
      ? rows(database, "SELECT * FROM document_files")
      : rows(database, FILES_AT, paths);
  const gone = new Map(found.map((row) => [text(row, "path"), row]));
  const replace = database.prepare("INSERT OR REPLACE INTO document_files VALUES (?, ?, ?, ?)");
  for (const [path, file] of files) {
    const stored = gone.get(path);
    gone.delete(path);
    const marked = file.markedHistorical ? 1 : 0;
    if (
      stored?.["stamp"] === file.stamp &&
      stored["content_hash"] === file.contentHash &&
      stored["marked_historical"] === marked
    )
      continue;
    replace.run(path, file.stamp, file.contentHash, marked);
  }
  const remove = database.prepare("DELETE FROM document_files WHERE path = ?");
  for (const path of gone.keys()) remove.run(path);
}
