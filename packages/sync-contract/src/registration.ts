import { syncContentHash } from "./hash.js";

/**
 * The project identity the repository Node registry and local knowledge records name. It began as
 * the Hub registration identity and keeps its exact bytes, so saved records still match.
 */
function registrationIdentity(input: { projectId: string; createdAt: string }): object {
  return {
    schemaVersion: 1,
    projectId: input.projectId,
    createdAt: input.createdAt,
  };
}

export function calculateProjectIdentityHash(input: {
  projectId: string;
  createdAt: string;
}): string {
  return syncContentHash(registrationIdentity(input));
}
