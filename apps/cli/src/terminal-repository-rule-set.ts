// ADR-0719: how a hook gets the owner rules that apply to every action without depending on the
// context server or a deadline. It reads the set Lervo built beside the knowledge store, checks it
// against the store's later events only, moves its position past the versions that left the rules
// unchanged, and when the set is missing, unreadable, or stale it
// builds the whole set in process from the store. A hook never delivers part of a set, and each
// miss is recorded where the attention report shows it.
import {
  knowledgeStoreDirectoryOf,
  openKnowledgeStoreStorage,
  openReadOnlyKnowledgeStoreStorage,
  type KnowledgeStoreStorage,
} from "@lervo/project-storage";
import type { RepositoryRuleSet } from "@lervo/repository-knowledge";
import {
  advanceRepositoryRuleSetPosition,
  buildRepositoryRuleSetFromStore,
  readRepositoryRuleSetFile,
  repositoryRuleSetFreshness,
} from "@lervo/repository-knowledge-runtime";

import {
  recordRepositoryRuleSetMiss,
  type RepositoryRuleSetMissReason,
} from "./repository-rule-set-misses.js";

export interface LoadedRepositoryRuleSet {
  /** The whole set, or null when none could be read or built. */
  set: RepositoryRuleSet | null;
  /** Why the built set was not delivered as found, or null when it was current. */
  miss: RepositoryRuleSetMissReason | null;
}

/** The stores a load reads; tests replace them. */
export interface RepositoryRuleSetPorts {
  storeDirectory: (evidenceRoot: string) => Promise<string>;
  openStore: (evidenceRoot: string) => Promise<KnowledgeStoreStorage>;
}

const defaultPorts: RepositoryRuleSetPorts = {
  storeDirectory: (evidenceRoot) => knowledgeStoreDirectoryOf(evidenceRoot),
  // Read-only first; a store this host never created is created, as the base block's hook does,
  // so a repository whose rules are still its own files builds its set all the same.
  openStore: (evidenceRoot) =>
    openReadOnlyKnowledgeStoreStorage(evidenceRoot).catch(() =>
      openKnowledgeStoreStorage(evidenceRoot),
    ),
};

async function foundSet(storeDirectory: string | null) {
  if (storeDirectory === null) return { status: "absent" as const };
  return readRepositoryRuleSetFile(storeDirectory).catch(() => ({ status: "invalid" as const }));
}

/**
 * The set for a hook of the checkout whose evidence root is `evidenceRoot`. While the repository
 * holds its rules the set is built each time, since rule files differ per checkout; that is no
 * miss. `record` is false for a caller whose sibling hook records the same miss.
 */
export async function loadRepositoryRuleSet(
  input: {
    evidenceRoot: string;
    executionRoot: string;
    hook: string;
    now: Date;
    record?: boolean;
  },
  ports: RepositoryRuleSetPorts = defaultPorts,
): Promise<LoadedRepositoryRuleSet> {
  const directory = await ports.storeDirectory(input.evidenceRoot).catch(() => null);
  const found = await foundSet(directory);
  const storage = await ports.openStore(input.evidenceRoot).catch(() => null);
  let loaded: LoadedRepositoryRuleSet;
  try {
    loaded = await loadWith(input, found, storage);
  } finally {
    await storage?.close().catch(() => undefined);
  }
  if (loaded.miss !== null && input.record !== false)
    await recordRepositoryRuleSetMiss(input.evidenceRoot, {
      at: input.now.toISOString(),
      reason: loaded.miss,
      hook: input.hook,
    }).catch(() => undefined);
  return loaded;
}

async function loadWith(
  input: { executionRoot: string; now: Date },
  found: Awaited<ReturnType<typeof foundSet>>,
  storage: KnowledgeStoreStorage | null,
): Promise<LoadedRepositoryRuleSet> {
  if (found.status === "read") {
    // Unchecked is said, never passed as current (owner rule `rule_71ba2fb394f82b0827829cd2`).
    if (storage === null) return { set: found.set, miss: "unchecked" };
    const freshness = repositoryRuleSetFreshness(storage, found.set);
    if (!freshness.stale) {
      // A failed advance keeps the old position: the set delivered is still current, and the next
      // hook reads the same versions again and tries again.
      await advanceRepositoryRuleSetPosition(storage, found.set, freshness.checkedThrough).catch(
        () => false,
      );
      return { set: found.set, miss: null };
    }
  }
  if (storage === null) return { set: null, miss: "unbuildable" };
  const reason: RepositoryRuleSetMissReason =
    found.status === "read" ? "stale" : found.status === "invalid" ? "invalid" : "missing";
  try {
    const { set } = await buildRepositoryRuleSetFromStore(storage, input.executionRoot, input.now);
    const expected = set.authority === "store" && !set.emptyHost;
    return { set, miss: expected ? reason : null };
  } catch {
    return found.status === "read"
      ? { set: found.set, miss: "unchecked" }
      : { set: null, miss: "unbuildable" };
  }
}
