import { UNVOUCHED_STAMP } from "./file-stamp.js";
import { repositoryScanWalkable, type RepositoryScanFingerprint } from "./scan-fingerprint.js";
import type { FileStamp } from "./scan-moved-files.js";
import type { RepositoryKnowledgePolicy } from "./types.js";

/** A fingerprint as plain data, for a store that outlives the process that scanned. */
export interface StoredRepositoryScanFingerprint {
  root: string;
  projectId: string;
  revision: string;
  ignored: readonly string[];
  lineages: string;
  taxonomy: string;
  directories: [string, string][];
  nestedWorkingTrees: string[];
  files: [path: string, absolute: string, stamp: string][];
  skillPackages: [string, string][];
}

/**
 * A stored stamp alone vouches for the bytes that were read, which a racy one cannot. Files
 * whose bytes the caller asked for, whether or not the scan did, are in `readBeside`.
 */
export function storedRepositoryScanFingerprint(
  fingerprint: RepositoryScanFingerprint,
  readBeside: ReadonlySet<string> = new Set(),
): StoredRepositoryScanFingerprint {
  const storedStamp = (path: string, { stamp, racy, bytesRead }: FileStamp) =>
    racy && (bytesRead || readBeside.has(path)) ? UNVOUCHED_STAMP : stamp;
  return {
    root: fingerprint.root,
    projectId: fingerprint.projectId,
    revision: fingerprint.revision,
    ignored: fingerprint.ignored,
    lineages: fingerprint.lineages,
    taxonomy: fingerprint.taxonomy,
    directories: [...fingerprint.directories],
    nestedWorkingTrees: [...fingerprint.nestedWorkingTrees],
    files: [...fingerprint.files].map(([path, file]) => [
      path,
      file.absolute,
      storedStamp(path, file),
    ]),
    skillPackages: [...fingerprint.skillPackages],
  };
}

/** The stored fingerprint again, with the walk's reach under the policy it was scanned with. */
export function restoredRepositoryScanFingerprint(
  stored: StoredRepositoryScanFingerprint,
  policy: Pick<RepositoryKnowledgePolicy, "exclude">,
): RepositoryScanFingerprint {
  return {
    root: stored.root,
    projectId: stored.projectId,
    walkable: repositoryScanWalkable(policy),
    revision: stored.revision,
    ignored: stored.ignored,
    lineages: stored.lineages,
    taxonomy: stored.taxonomy,
    directories: new Map(stored.directories),
    nestedWorkingTrees: [...stored.nestedWorkingTrees],
    files: new Map(
      stored.files.map(([path, absolute, stamp]) => [
        path,
        { absolute, stamp, racy: false, bytesRead: true },
      ]),
    ),
    skillPackages: new Map(stored.skillPackages),
  };
}
