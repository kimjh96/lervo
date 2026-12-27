// Where a knowledge writer in this checkout writes (ADR-0687, rollout step 4): the host store once
// the project's knowledge moved there, the files of a convergence view, or nowhere yet when this
// checkout's event writer is older than the store's schema. A repository that has not moved is
// `repository`: Lervo commits none of its own work there (ADR-0708). Every owner-knowledge writer
// asks here before it writes.
import { writerEventSchemaVersion } from "@lervo/event-contract";
import { openKnowledgeStoreStorage, type KnowledgeStoreStorage } from "@lervo/project-storage";
import { knowledgeAuthority } from "@lervo/repository-knowledge";

import { knowledgeStoreWritable, readKnowledgeStore } from "./knowledge-store.js";
import { knowledgeStoreViewOf } from "./knowledge-store-view-location.js";
import { KNOWLEDGE_STORE_EVENT_SCHEMA_VERSION } from "./knowledge-store-writability.js";

/**
 * Stores opened from inside a convergence view. Every writer there writes the view's repository
 * bytes, and harvest alone carries the verified result to the store (knowledge-store.md
 * "Convergence under store authority"), so the store has one writer of convergence results.
 */
const viewStores = new WeakSet<KnowledgeStoreStorage>();

/**
 * Where an owner rule captured in this checkout goes (product owner, 2026-12-01). Two clones of a
 * project on one host share its store but each activates its own event writer. Once the project's
 * authority is `store`, a clone whose writer is older than schema 20 can write neither the store
 * nor its own rule files, which no store reader reads. Its captured rule is therefore held in its
 * capture queue, with attention that the rule applies after an upgrade, and retried once the
 * follower activates schema 20 there. Nothing is dropped and nothing goes where no one reads it.
 */
export type KnowledgeOwnerWriteRoute =
  /** The repository's knowledge has not moved to the store. */
  | { route: "repository" }
  /** A root inside a convergence view, whose files harvest carries to the store. */
  | { route: "view" }
  | { route: "store" }
  | {
      route: "held";
      reason: "knowledge_writer_upgrade_pending";
      writableEventSchemaVersion: number;
    };

export function knowledgeOwnerWriteRoute(storage: KnowledgeStoreStorage): KnowledgeOwnerWriteRoute {
  if (viewStores.has(storage)) return { route: "view" };
  if (knowledgeAuthority(readKnowledgeStore(storage), storage.manifest.projectId) === "repository")
    return { route: "repository" };
  if (knowledgeStoreWritable(storage)) return { route: "store" };
  return {
    route: "held",
    reason: "knowledge_writer_upgrade_pending",
    writableEventSchemaVersion: writerEventSchemaVersion(storage.writableEventSchemaVersion),
  };
}

/** Whether the root holds its knowledge as files: a repository that has not moved, or a view. */
export function knowledgeHeldAsFiles(
  route: KnowledgeOwnerWriteRoute,
): route is { route: "repository" } | { route: "view" } {
  return route.route === "repository" || route.route === "view";
}

/** The repository's knowledge has not moved to the store, so Lervo's own stages wait (ADR-0708). */
export const KNOWLEDGE_STORE_MIGRATION_PENDING = "knowledge_store_migration_pending";

/** The store could not be read, so where Lervo may write is unknown; it does not guess. */
export const KNOWLEDGE_STORE_UNREADABLE = "knowledge_store_unreadable";

export const KNOWLEDGE_WRITER_UPGRADE_PENDING = "knowledge_writer_upgrade_pending";

/**
 * The project's knowledge is in the store, and this checkout's event writer cannot write it yet.
 * What the writer would have written waits, and is written once the follower activates schema 20
 * here. An owner rule stays in the capture queue; derived knowledge is derived again then.
 */
export class KnowledgeWriterUpgradePendingError extends Error {
  readonly code = KNOWLEDGE_WRITER_UPGRADE_PENDING;

  constructor(readonly writableEventSchemaVersion: number) {
    super(
      `Held, not in force: this project's knowledge is in the Lervo store, which takes event schema ${KNOWLEDGE_STORE_EVENT_SCHEMA_VERSION}, and this checkout writes schema ${writableEventSchemaVersion}. It applies after this checkout upgrades (lervo upgrade); nothing is lost.`,
    );
    this.name = "KnowledgeWriterUpgradePendingError";
  }
}

/** Runs `use` with the project's host knowledge store open, and closes it after. */
export async function withKnowledgeStoreAt<T>(
  repositoryRoot: string,
  use: (storage: KnowledgeStoreStorage) => Promise<T>,
): Promise<T> {
  const storage = await openKnowledgeStoreStorage(repositoryRoot);
  if ((await knowledgeStoreViewOf(repositoryRoot).catch(() => null)) !== null)
    viewStores.add(storage);
  try {
    return await use(storage);
  } finally {
    await storage.close();
  }
}

/** The route of an owner-knowledge write from this checkout. */
export function readKnowledgeOwnerWriteRoute(
  repositoryRoot: string,
): Promise<KnowledgeOwnerWriteRoute> {
  return withKnowledgeStoreAt(repositoryRoot, async (storage) => knowledgeOwnerWriteRoute(storage));
}
