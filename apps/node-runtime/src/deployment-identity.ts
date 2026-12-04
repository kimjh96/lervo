import { defaultNodeFleetRegistryPath, listNodeFleetInstances } from "@lervo/repository-registry";

import type { NodeRuntimeEventReaderIdentity } from "./health-contract.js";

/**
 * ADR-0694: the reader identity this Node writes in its health file. `destinationId` names the
 * retired Hub destination, kept as a label because 0.80.0 and the CLI compare the identity with
 * the Node's registry entry. It is read from that entry, never from an ignored `hub` block.
 * Without a readable entry the identity is left out: the file stays valid everywhere, and a
 * format raise treats the project as having no Node, or refuses while an entry exists.
 */
export async function nodeReaderIdentity(input: {
  projectId: string;
  repositoryIdentityHash: string;
  registryPath?: string;
}): Promise<NodeRuntimeEventReaderIdentity | undefined> {
  try {
    const entry = (
      await listNodeFleetInstances(input.registryPath ?? defaultNodeFleetRegistryPath())
    ).find((instance) => instance.projectId === input.projectId);
    return entry === undefined
      ? undefined
      : {
          projectId: input.projectId,
          repositoryIdentityHash: input.repositoryIdentityHash,
          destinationId: entry.destinationId,
        };
  } catch {
    return undefined;
  }
}
