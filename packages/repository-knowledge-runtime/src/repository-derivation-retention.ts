import { resolve } from "node:path";

import { documentDerivations, type DocumentDerivations } from "@lervo/repository-knowledge";

/** Repositories one process keeps derivations for: a host serves a few, each with a view. */
const MAXIMUM_RETAINED_REPOSITORIES = 8;

/**
 * What each repository's documents came to, kept for the life of the process (ADR-1045). Unlike an
 * observation it needs no fence and no age: a derivation is keyed by everything it is made from.
 */
export function repositoryDerivationRetention() {
  const retained = new Map<string, DocumentDerivations>();
  return {
    of(root: string): DocumentDerivations {
      const path = resolve(root);
      const derivations = retained.get(path) ?? documentDerivations();
      retained.delete(path);
      retained.set(path, derivations);
      while (retained.size > MAXIMUM_RETAINED_REPOSITORIES)
        retained.delete(retained.keys().next().value!);
      return derivations;
    },
  };
}
