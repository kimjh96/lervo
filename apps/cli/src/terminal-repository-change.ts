import {
  writerEventSchemaVersion,
  repositoryChangeEventSchemaVersion,
} from "@lervo/event-contract";
import { captureTerminalRepositorySnapshot } from "./terminal-repository-snapshot.js";
import type { RepositorySnapshot } from "@lervo/orchestrator";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  appendRepositoryChange,
  planRepositoryChangeInRepository,
  type PlannedRepositoryChange,
  type RepositoryKnowledgeJobAdmission,
  type TerminalIntegrationProvider,
} from "@lervo/repository-knowledge";
import type { OutboxTransaction } from "@lervo/storage-contract";

import { terminalEventDraft } from "./terminal-event-coordinates.js";
import type {
  TerminalLifecycleInspection,
  UnmanagedTerminalCoordinates,
} from "./terminal-hook-contract.js";
import { lifecycleRepositorySnapshot } from "./terminal-lifecycle-snapshot.js";
import {
  readPreparedRepositorySnapshot,
  type PreparedRepositorySnapshot,
} from "./terminal-prepared-snapshot.js";
import { turnAuthoredFiles, type TurnEnd } from "./terminal-turn-authored-files.js";

/**
 * The durable background-knowledge source for a changed terminal turn (ADR-0433). It needs the
 * snapshot `root` prepared at prompt submission and a v3 event writer; otherwise the turn records
 * none. `root` is the repository's own checkout: a turn that began there and ended in a linked
 * worktree still records what `root` holds now, and one that only worked in a linked worktree has no
 * snapshot here, since branch changes are not the repository's (ADR-0633).
 */
export async function plannedTerminalRepositoryChange(input: {
  root: string;
  /** The checkout the turn ended in, which `lifecycle` inspected. */
  endedIn: string;
  storage: Pick<ProjectStorage, "writableEventSchemaVersion" | "artifacts"> &
    Partial<Pick<ProjectStorage, "manifest">>;
  contextPayload: Record<string, unknown>;
  lifecycle: TerminalLifecycleInspection;
  turnEventId: string;
  occurredAt: string;
}): Promise<PlannedRepositoryChange | null> {
  // The inspection compared the checkout the turn ended in, so it only answers for that one.
  const inspected = input.endedIn === input.root;
  if (
    (inspected && !input.lifecycle.repositoryChange.changed) ||
    writerEventSchemaVersion(input.storage.writableEventSchemaVersion) <
      repositoryChangeEventSchemaVersion
  )
    return null;
  if (typeof input.contextPayload.observationId !== "string") return null;
  const before = await readPreparedRepositorySnapshot(
    input.root,
    input.contextPayload.observationId,
  );
  if (before === null || before.revision !== input.lifecycle.repositoryChange.beforeRevision)
    return null;
  // The snapshot lifecycle inspection just captured; walking again cost about 200 ms per Stop. A
  // change after that inspection belongs to the next observed turn.
  const after =
    lifecycleRepositorySnapshot(input.lifecycle, input.root) ??
    (await captureTerminalRepositorySnapshot(input.root));
  if (inspected && after.revision !== input.lifecycle.repositoryChange.afterRevision) return null;
  if (after.revision === before.revision) return null;
  const planned = await planRepositoryChangeInRepository({
    repositoryRoot: input.root,
    ...(input.storage.manifest === undefined
      ? {}
      : { projectId: input.storage.manifest.projectId }),
    sourceKind: "terminal_turn",
    sourceEventId: input.turnEventId,
    before,
    after,
    occurredAt: input.occurredAt,
  });
  if (planned === null) return null;
  const stored = await input.storage.artifacts.put(planned.manifestContent);
  if (stored.contentHash !== planned.payload.sourceManifest.contentHash)
    throw new Error("The repository change manifest differs from its stored artifact.");
  return planned;
}

/**
 * The paths a turn itself changed in `root` between two snapshots: added, removed, or rehashed, by
 * the rule declarations use (`turnAuthoredFiles`). Bytes a branch switch or a merge of older work
 * brought in are not the turn's, though the repository change above still covers them. `end` is
 * given for a turn judged after it ended.
 */
export async function turnChangedPaths(input: {
  root: string;
  before: RepositorySnapshot;
  after: RepositorySnapshot;
  turnStartedAt: Date;
  end?: TurnEnd;
}): Promise<string[]> {
  const { before, after } = input;
  const files = await turnAuthoredFiles({
    root: input.root,
    preparedHead: Object.values(before.commits ?? {})[0] ?? null,
    turnStartedAt: input.turnStartedAt,
    beforeFiles: before.files,
    afterFiles: after.files,
    ...(input.end === undefined ? {} : { end: input.end }),
  });
  const paths = new Set([...Object.keys(before.files), ...Object.keys(files)]);
  return [...paths].filter((path) => before.files[path] !== files[path]).sort();
}

/**
 * The paths the turn ending now changed in `root` since `before`, the snapshot its prompt prepared
 * there (`turnChangedPaths`). Empty when the lifecycle inspection found nothing changed.
 */
export async function stoppedTurnPaths(
  root: string,
  before: PreparedRepositorySnapshot,
  lifecycle: TerminalLifecycleInspection,
  turnStartedAt: Date,
): Promise<string[]> {
  if (!lifecycle.repositoryChange.changed) return [];
  // The bytes lifecycle inspection captured; reading again after a served Stop answered could count
  // the next turn's edits.
  const after =
    lifecycleRepositorySnapshot(lifecycle, root) ?? (await captureTerminalRepositorySnapshot(root));
  return turnChangedPaths({ root, before, after, turnStartedAt });
}

/** Appends the planned change with the observed turn's coordinates in the Stop transaction. */
export function appendTerminalRepositoryChange(
  transaction: OutboxTransaction,
  input: {
    projectId: string;
    coordinates: UnmanagedTerminalCoordinates;
    provider: TerminalIntegrationProvider;
    occurredAt: string;
    change: PlannedRepositoryChange;
    /** ADR-0605: whether this host holds knowledge jobs; the event is appended either way. */
    admission: RepositoryKnowledgeJobAdmission;
  },
): boolean {
  const {
    type: _type,
    payload: _payload,
    schemaVersion: _version,
    ...draft
  } = terminalEventDraft({
    projectId: input.projectId,
    coordinates: input.coordinates,
    provider: input.provider,
    type: "terminal.turn.observed",
    occurredAt: input.occurredAt,
    payload: {},
  });
  return appendRepositoryChange(transaction, draft, input.change, input.admission).enqueued;
}
