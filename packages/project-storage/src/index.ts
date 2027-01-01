export { mutateAgentOrganization } from "./agent-organization-mutation.js";
export * from "./bootstrap.js";
export * from "./coordination-home.js";
export {
  gitCoordinates,
  type GitCoordinates,
  type GitCoordinatesOptions,
  type GitDiscovery,
} from "./coordination-git-coordinates.js";
export * from "./coordination-records.js";
export { withGitAnswersWithin } from "./git-answer-limit.js";
export * from "./layout.js";
export * from "./repository-source-gate.js";
export * from "./types.js";
export {
  knowledgeStoreCreated,
  knowledgeStoreDirectory,
  knowledgeStoreDirectoryOf,
  openKnowledgeStoreStorage,
  openReadOnlyKnowledgeStoreStorage,
  type KnowledgeStoreStorage,
} from "./knowledge-store-storage.js";
export { keepKnowledgeStores, type KnowledgeStoreKeeper } from "./knowledge-store-keeper.js";

export {
  watchKnowledgeStoreChanges,
  watchProjectEventChanges,
  type ProjectEventWatchOptions,
} from "./event-wakeup.js";
/** ADR-0602: the visible state of the event-store wake channel, for health and attention. */
/** ADR-0680: the history-move marker every event writer honors, and the refusal it raises. */
export {
  EventStoreError,
  readStoreMoveMarker,
  STORE_MOVE_MARKER_NAME,
  storeMoveMarkerPath,
  type StoreMoveMarker,
} from "@lervo/event-store-sqlite";
export {
  holdProcessPresence,
  ownedPresenceDirectory,
  inspectEventStoreChannel,
  localProcessAlive,
  localProcessIdentity,
  probeProcessPresence,
  processPresenceDirectory,
  wakeProcessPresence,
  waitForProcessExit,
  type HeldProcessPresence,
  type ProcessPresenceProbe,
  type EventStoreChannelIssue,
  type LocalProcessIdentity,
} from "@lervo/event-store-sqlite";
export { onWatchGap, watchDirectory } from "./directory-watch.js";
export {
  watchChangeToken,
  type ChangeTokenChannel,
  type ChangeTokenWatchHealth,
  type ChangeTokenWatchOptions,
} from "./change-token-watch.js";

export { createProjectStoragePool } from "./storage-pool.js";
export { inspectProjectStore, type ProjectStorePresence } from "./store-presence.js";
export { acquireTransitionLock } from "./transition-file-lock.js";
