// The host store that ADR-0687 keeps Lervo knowledge in: one event store and CAS per project in this
// user's Lervo state directory, not under a checkout. Every checkout and worktree of a project on one
// host opens the same store, so they read one version, and the store outlives any checkout.
import { join } from "node:path";
import { access, mkdir } from "node:fs/promises";

import { FileSystemCas } from "@lervo/cas";
import { SQLiteEventStore, userStateDirectory } from "@lervo/event-store-sqlite";
import {
  inspectProjectStorageCoordinates,
  loadProjectManifest,
  resolveProjectPaths,
} from "@lervo/project";

import { KNOWLEDGE_STORE_DATABASE } from "./knowledge-store-database.js";
import { validateRepositoryRoot } from "./layout.js";
import {
  type CloseableArtifactStore,
  type ProjectStorage,
  type ProjectStorageBackends,
  ProjectStorageError,
} from "./types.js";

/** What the knowledge store reads and writes: a project's events and content, not its checkout. */
export type KnowledgeStoreStorage = Pick<
  ProjectStorage,
  "manifest" | "writableEventSchemaVersion" | "events" | "artifacts" | "close"
> & {
  /**
   * The store's directory on this host, where Lervo also keeps what it builds from the store, such
   * as the delivery text of the rules that apply to every action (ADR-0719). Absent for a store
   * that has no directory, such as one a test keeps in memory.
   */
  readonly directory?: string;
};

const PROJECT_ID = /^prj_[A-Za-z0-9_]{1,64}$/u;

/**
 * The directory of a project's knowledge store under `home`, by default this user's Lervo state
 * directory. It is the one `LERVO_USER_STATE_DIRECTORY` overrides and the knowledge resident is
 * configured with, so the CLI and the resident open the same store; no new setting exists for it.
 */
export function knowledgeStoreDirectory(projectId: string, home = userStateDirectory()): string {
  if (!PROJECT_ID.test(projectId))
    throw new ProjectStorageError("storage_layout_invalid", "The project ID cannot name a store.");
  return join(home, "knowledge", projectId);
}

const defaultBackends: ProjectStorageBackends = {
  openEventStore: (options) => SQLiteEventStore.open(options),
  openArtifactStore: (root) => FileSystemCas.open(root),
};

/**
 * The store directory of the project whose checkout is `repositoryRoot`, read from the checkout's
 * manifest alone: nothing is opened or created, so a hook can find what Lervo built beside the
 * store without opening its event database.
 */
export async function knowledgeStoreDirectoryOf(
  repositoryRoot: string,
  options: { home?: string } = {},
): Promise<string> {
  const paths = resolveProjectPaths(repositoryRoot);
  await validateRepositoryRoot(paths);
  const manifest = await loadProjectManifest(paths.repositoryRoot);
  return knowledgeStoreDirectory(manifest.projectId, options.home);
}

/**
 * Whether the checkout's project has a knowledge store. Only a store that is not there answers no;
 * one that cannot be looked at throws.
 */
export async function knowledgeStoreCreated(
  repositoryRoot: string,
  options: { home?: string } = {},
): Promise<boolean> {
  const directory = await knowledgeStoreDirectoryOf(repositoryRoot, options);
  try {
    await access(join(directory, KNOWLEDGE_STORE_DATABASE));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Which store a checkout opens, and the event schema it may write there. */
export type KnowledgeStoreLocation = Required<
  Pick<KnowledgeStoreStorage, "manifest" | "writableEventSchemaVersion" | "directory">
>;

/** Reads from the checkout of `repositoryRoot` which store it opens; it opens and creates nothing. */
export async function locateKnowledgeStore(
  repositoryRoot: string,
  home?: string,
): Promise<KnowledgeStoreLocation> {
  const paths = resolveProjectPaths(repositoryRoot);
  await validateRepositoryRoot(paths);
  const manifest = await loadProjectManifest(paths.repositoryRoot);
  const { writer } = await inspectProjectStorageCoordinates(paths.repositoryRoot);
  if (writer.projectId !== manifest.projectId)
    throw new ProjectStorageError(
      "storage_binding_changed",
      "The project changed during storage opening.",
    );
  return {
    manifest,
    writableEventSchemaVersion: writer.coordinate.selectedEventSchemaVersion,
    directory: knowledgeStoreDirectory(manifest.projectId, home),
  };
}

/**
 * Opens the knowledge store of the project whose checkout is `repositoryRoot`. The checkout gives
 * only the project ID and the event schema its writer has activated; the store writes schema 20
 * only after the repository activates it, so a store never holds events a reader cannot read.
 * `busyTimeoutMs` bounds how long each write waits for another writer. The wait blocks the calling
 * thread, its timers included, so a caller with a deadline passes one shorter than that deadline.
 */
export async function openKnowledgeStoreStorage(
  repositoryRoot: string,
  options: { home?: string; backends?: ProjectStorageBackends; busyTimeoutMs?: number } = {},
): Promise<KnowledgeStoreStorage> {
  return openLocatedKnowledgeStore(
    await locateKnowledgeStore(repositoryRoot, options.home),
    options,
  );
}

/** Opens the store that `locateKnowledgeStore` found. */
export async function openLocatedKnowledgeStore(
  { manifest, writableEventSchemaVersion, directory }: KnowledgeStoreLocation,
  options: { backends?: ProjectStorageBackends; busyTimeoutMs?: number } = {},
): Promise<KnowledgeStoreStorage> {
  await mkdir(join(directory, "cas"), { recursive: true, mode: 0o700 });
  const backends = options.backends ?? defaultBackends;
  const events = await backends.openEventStore({
    path: join(directory, KNOWLEDGE_STORE_DATABASE),
    projectId: manifest.projectId,
    writableEventSchemaVersion,
    ...(options.busyTimeoutMs === undefined ? {} : { busyTimeoutMs: options.busyTimeoutMs }),
  });
  let artifacts;
  try {
    artifacts = await backends.openArtifactStore(join(directory, "cas"));
  } catch (error) {
    events.close();
    throw error;
  }
  const opened = artifacts;
  return {
    manifest,
    writableEventSchemaVersion,
    events,
    artifacts: opened,
    directory,
    async close() {
      try {
        await opened.close?.();
      } finally {
        events.close();
      }
    },
  };
}

/**
 * Opens a project's existing knowledge store to read it, and never writes events: no directory is
 * made, no write lock is taken, and the event database is not put in WAL mode. A reader that only
 * looks, such as `repository.list` asking whether this host is empty, uses it. The first open may
 * create the database's `-wal` and `-shm` files when they are absent; later opens touch no file a
 * watch of the store follows. A store that was never created fails to open.
 */
export async function openReadOnlyKnowledgeStoreStorage(
  repositoryRoot: string,
  options: { home?: string } = {},
): Promise<KnowledgeStoreStorage> {
  const { manifest, writableEventSchemaVersion, directory } = await locateKnowledgeStore(
    repositoryRoot,
    options.home,
  );
  const events = await SQLiteEventStore.openReadOnly({
    path: join(directory, KNOWLEDGE_STORE_DATABASE),
    projectId: manifest.projectId,
  });
  let artifacts: CloseableArtifactStore;
  try {
    artifacts = await FileSystemCas.openReadOnly(join(directory, "cas"));
  } catch (error) {
    events.close();
    throw error;
  }
  const opened = artifacts;
  return {
    manifest,
    writableEventSchemaVersion,
    events,
    artifacts: opened,
    directory,
    async close() {
      try {
        await opened.close?.();
      } finally {
        events.close();
      }
    },
  };
}
