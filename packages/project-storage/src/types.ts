import type { EventSchemaVersion } from "@lervo/event-contract";
import { type LervoProjectPaths } from "@lervo/project";
import { type ProjectManifest } from "@lervo/schemas";
import { type ArtifactStore, type OutboxStore } from "@lervo/storage-contract";

export type ProjectStorageErrorCode =
  | "cleanup_failed"
  | "coordination_busy"
  | "coordination_git_unanswered"
  | "coordination_home_invalid"
  | "coordination_lock_left"
  | "coordination_migration_conflict"
  | "coordination_state_conflict"
  | "storage_layout_invalid"
  | "storage_binding_changed"
  | "storage_writer_not_active"
  | "storage_busy";

export class ProjectStorageError extends Error {
  /** What stands in the way and what to do, when trying again alone cannot succeed. */
  readonly remedy: string | undefined;

  constructor(
    readonly code: ProjectStorageErrorCode,
    message: string,
    options?: ErrorOptions & { readonly remedy?: string },
  ) {
    super(message, options);
    this.name = "ProjectStorageError";
    this.remedy = options?.remedy;
  }
}

export interface CloseableArtifactStore extends ArtifactStore {
  close?(): void | Promise<void>;
}

export interface ProjectStorageBackends {
  openEventStore(options: {
    path: string;
    projectId: string;
    writableEventSchemaVersion: EventSchemaVersion;
    reportStorage?: "sqlite_v1";
    busyTimeoutMs?: number;
  }): Promise<OutboxStore>;
  openArtifactStore(root: string): Promise<CloseableArtifactStore>;
}

export interface ProjectStorage {
  readonly readOnly?: boolean;
  readonly reportStorageCoordinateHash?: string | null;
  readonly manifest: ProjectManifest;
  readonly paths: LervoProjectPaths;
  readonly writableEventSchemaVersion?: EventSchemaVersion;
  readonly events: OutboxStore;
  readonly artifacts: CloseableArtifactStore;
  close(): Promise<void>;
}

export interface RepositoryCoordinationHome {
  schemaVersion: 1;
  repositoryInstanceId: string;
  storageKind: "git_common_directory" | "standalone_checkout";
  root: string;
  workforce: string;
  workspaces: string;
  integrations: string;
  integrationAttempts: string;
  cleanupJournals: string;
  events: string;
  locks: string;
}

export type RepositoryCoordinationCollection =
  "workspaces" | "integrations" | "integrationAttempts" | "cleanupJournals" | "events";

export interface RepositoryCoordinationRecord<T> {
  value: T;
  contentHash: string;
}

/** How a caller opens project storage. */
export interface ProjectStorageOpenOptions {
  /**
   * How long an event write waits for another writer, at most SQLite's default. A caller that holds
   * a lock of its own waits briefly and gives up instead of holding the lock.
   */
  readonly busyTimeoutMs?: number;
}
