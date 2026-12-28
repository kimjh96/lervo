import { lstat } from "node:fs/promises";
import { resolve } from "node:path";

import type { DocumentLayoutSnapshotEntry } from "@lervo/documents";

import { readRepositoryFileSource } from "./scanner-file-source.js";
import { isPublicationPage } from "./scanner-intake.js";
import {
  RepositoryKnowledgeError,
  type RepositoryKnowledgePolicy,
  type RepositoryKnowledgeScan,
  type RepositorySource,
  type RepositorySourceUnitIdentity,
} from "./types.js";
import { walkedFileSource } from "./walked-file-source.js";

export const documentPath = /\.mdx?$/iu;

function snapshotEntries(sources: readonly RepositorySource[]): DocumentLayoutSnapshotEntry[] {
  return sources.flatMap((source) =>
    source.status === "included" && documentPath.test(source.path) && source.contentHash !== null
      ? [{ path: source.path, contentHash: source.contentHash, ownership: "user" as const }]
      : [],
  );
}

/** The documents a scan left out as generated; a directory's capacity counts them too. */
export function generatedDocumentsLeftOut(
  scan: Pick<RepositoryKnowledgeScan<RepositorySourceUnitIdentity>, "generatedPathsLeftOut">,
): string[] {
  return scan.generatedPathsLeftOut.filter((path) => documentPath.test(path));
}

/** What the scanner would have made of one left-out file; null for a publication page. */
async function leftOutSource(
  root: string,
  projectId: string,
  policy: RepositoryKnowledgePolicy,
  path: string,
): Promise<RepositorySource | null> {
  const absolute = resolve(root, path);
  const stats = await lstat(absolute);
  if (!stats.isFile())
    throw new RepositoryKnowledgeError("source_bytes_changed", `${path} changed after the scan.`);
  if (await isPublicationPage(path, absolute, policy.publicationRoot)) return null;
  const walked = walkedFileSource({
    projectId,
    path,
    // The layout reads only the path and the hash, so the identity of a moved document is not asked.
    identityPath: undefined,
    byteCount: stats.size,
    limits: policy.limits,
  });
  return "decided" in walked ? walked.decided : readRepositoryFileSource(absolute, walked.unread);
}

/**
 * Every document of the repository as the layout counts it: those the scan holds, and those it
 * left out as generated, decided by the scanner's own rules. Null when a left-out document moved
 * since the scan, so the caller scans again.
 */
export async function documentLayoutSnapshot(input: {
  root: string;
  policy: RepositoryKnowledgePolicy;
  scan: RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;
}): Promise<DocumentLayoutSnapshotEntry[] | null> {
  const { root, policy, scan } = input;
  const leftOut: RepositorySource[] = [];
  try {
    for (const path of generatedDocumentsLeftOut(scan)) {
      const source = await leftOutSource(root, scan.projectId, policy, path);
      if (source !== null) leftOut.push(source);
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "source_bytes_changed" || code === "ENOENT" || code === "ENOTDIR") return null;
    throw error;
  }
  return snapshotEntries([...scan.sources, ...leftOut]);
}
