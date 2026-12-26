import { extname } from "node:path";

import { repositoryAgentArtifactForPath } from "./agent-artifact-profile.js";
import { stableId } from "./integrity.js";
import {
  agentArtifactFields,
  binaryExtensions,
  repositorySourceKindForPath,
  secretCandidatePath,
} from "./repository-source-classification.js";
import type { RepositoryKnowledgePolicy, RepositorySource } from "./types.js";

/** The fields a walked entry's path decides, before anything is known of its bytes. */
export function walkedPathFields(input: {
  projectId: string;
  path: string;
  /** The path a moved document keeps its identity from; undefined for one that never moved. */
  identityPath: string | undefined;
}): Pick<RepositorySource, "sourceId" | "path" | "identityPath" | "kind" | "agentArtifact"> {
  const { projectId, path, identityPath } = input;
  return {
    sourceId: stableId("src", { projectId, path: identityPath ?? path }),
    path,
    ...(identityPath === undefined ? {} : { identityPath }),
    kind: repositorySourceKindForPath(path),
    ...agentArtifactFields(path),
  };
}

/**
 * What a walked regular file is before its bytes are read: a source its path and size already
 * decide, or one to read. A scan and a patched scan index (ADR-0990) decide a file here alike.
 */
export function walkedFileSource(input: {
  projectId: string;
  path: string;
  identityPath: string | undefined;
  byteCount: number;
  limits: Pick<RepositoryKnowledgePolicy["limits"], "maxFileBytes">;
}): { decided: RepositorySource } | { unread: RepositorySource } {
  const { path, byteCount } = input;
  const fields = walkedPathFields(input);
  if (secretCandidatePath(path))
    return {
      decided: {
        ...fields,
        status: "excluded",
        classification: "secret_candidate",
        byteCount,
        contentHash: null,
        reason: "secret_candidate_bytes_not_read",
      },
    };
  const unread: RepositorySource = {
    ...fields,
    status: "unsupported",
    classification: "unsupported",
    byteCount,
    contentHash: null,
  };
  // An opaque resource keeps only its hash, so neither its size nor its extension refuses it.
  if (repositoryAgentArtifactForPath(path)?.contentHandling === "opaque_resource")
    return { unread };
  if (byteCount > input.limits.maxFileBytes)
    return { decided: { ...unread, reason: "file_size_limit" } };
  if (binaryExtensions.has(extname(path).toLowerCase()))
    return { decided: { ...unread, kind: "other", reason: "binary_file" } };
  return { unread };
}
