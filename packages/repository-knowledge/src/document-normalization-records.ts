// Where reviewed document normalization records are read from (ADR-0687). While the repository
// holds its knowledge, they are the YAML files under `.lervo/knowledge/document-normalizations/`.
// Once the store holds it, the store's `normalization_result` items replace those files, and any
// record file still in the checkout before its cleanup pull request merges is ignored.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { parse } from "yaml";

import { listKnowledgeArtifactPaths, shardedKnowledgeArtifactPath } from "./artifact-paths.js";

const DOCUMENT_NORMALIZATION_RECORD_DIRECTORY = ".lervo/knowledge/document-normalizations";

/**
 * The repository path of a record's text, from its record ID; `null` for text with no valid ID.
 * The store keeps a record by that path, which is the one a migrated record file had.
 */
export function documentNormalizationRecordPath(content: string): string | null {
  let recordId: unknown;
  try {
    recordId = (parse(content) as { recordId?: unknown } | null)?.recordId;
  } catch {
    return null;
  }
  return typeof recordId === "string" && /^knormdoc_[a-f0-9]{24}$/u.test(recordId)
    ? shardedKnowledgeArtifactPath(DOCUMENT_NORMALIZATION_RECORD_DIRECTORY, recordId, "yaml")
    : null;
}

/** A record as the knowledge store keeps it: its repository path and its YAML text. */
export interface StoredDocumentNormalizationRecord {
  path: string;
  content: string;
}

/**
 * Every record with its text, or `null` text for a file that could not be read. `stored`, when
 * given, is the store's set and the checkout is not read.
 */
export async function readDocumentNormalizationRecords(
  root: string,
  stored?: readonly StoredDocumentNormalizationRecord[],
): Promise<{ path: string; content: string | null }[]> {
  if (stored !== undefined) return [...stored];
  const paths = await listKnowledgeArtifactPaths({
    root,
    directory: DOCUMENT_NORMALIZATION_RECORD_DIRECTORY,
    extension: "yaml",
    maximumFiles: 20_000,
  });
  return Promise.all(
    paths.map(async (path) => ({
      path,
      content: await readFile(resolve(root, path), "utf8").catch(() => null),
    })),
  );
}
