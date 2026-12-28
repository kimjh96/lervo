// The session host's report of a hosted session's process exit (`session.exited`). It covers the
// ends the provider's `SessionEnd` hook cannot record, such as a crash or a killed process.
import { hostedSessionEventSchemaVersion, writerEventSchemaVersion } from "@lervo/event-contract";
import { openProjectStorage } from "@lervo/project-storage";
import {
  defaultRepositoryRegistryPath,
  resolveRegisteredRepository,
} from "@lervo/repository-registry";

import { hostedLaunchRecordsPath, latestHostedLaunchOfSession } from "./hosted-launch-records.js";
import {
  appendHostedSessionEvents,
  endedEvent,
  hostedSessionRunId,
  providerSessionDigest,
  type HostedSessionEventOutcome,
  type HostedSessionEventStore,
} from "./hosted-session-events.js";
import type { HostedLaunchRecord } from "./hosted-launch-records.js";

/** What the report did: `skipped` when the hook already recorded this launch's end. */
export type HostedSessionExitOutcome = HostedSessionEventOutcome | "skipped" | "unknown_session";

/**
 * Whether an end of `record`'s launch is already recorded, by its hook or an earlier report. An end
 * the session started again after is the earlier run's: a renewal prepares the launch while that
 * one still runs (ADR-1065).
 */
export function launchEndRecorded(
  store: HostedSessionEventStore,
  record: HostedLaunchRecord,
): boolean {
  const digest = providerSessionDigest(record.provider, record.sessionId);
  const last = (type: "terminal.session.launched" | "terminal.session.ended") =>
    store.events
      .list({ runId: hostedSessionRunId(record.workspaceId), types: [type] })
      .filter((event) => event.payload.providerSessionDigest === digest)
      .reduce((latest, { occurredAt }) => (occurredAt > latest ? occurredAt : latest), "");
  const ended = last("terminal.session.ended");
  return ended >= record.preparedAt && ended >= last("terminal.session.launched");
}

/** Records `process_exited` for `record` unless its launch's end is already recorded. */
export function appendProcessExit(
  store: HostedSessionEventStore,
  record: HostedLaunchRecord,
  exitCode: number | null,
  occurredAt: string,
): HostedSessionExitOutcome {
  if (writerEventSchemaVersion(store.writableEventSchemaVersion) < hostedSessionEventSchemaVersion)
    return "inactive";
  if (launchEndRecorded(store, record)) return "skipped";
  return appendHostedSessionEvents(store, [
    endedEvent(record, occurredAt, "process_exited", exitCode),
  ]);
}

/** Answers `session.exited` for the newest launch of `sessionId`. */
export async function recordHostedSessionExit(
  sessionId: string,
  exitCode: number | null,
  now: () => Date = () => new Date(),
): Promise<{ status: HostedSessionExitOutcome }> {
  const record = await latestHostedLaunchOfSession(hostedLaunchRecordsPath(), sessionId);
  if (record === null) return { status: "unknown_session" };
  const repository = await resolveRegisteredRepository({
    registryPath: defaultRepositoryRegistryPath(),
    projectId: record.projectId,
  });
  const storage = await openProjectStorage(repository.repositoryRoot);
  try {
    return { status: appendProcessExit(storage, record, exitCode, now().toISOString()) };
  } finally {
    await storage.close();
  }
}
