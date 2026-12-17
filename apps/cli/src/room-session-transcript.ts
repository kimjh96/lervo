// A session's own transcript, through its provider's adapter (Lervo ADE rooms, "Answers across a
// restart"): the core keeps no message text, so the transcript is the only place a message lives
// once the process that followed it ended.
import { hasTranscriptReader, type HostedTranscriptItem } from "@lervo/adapter-contract";
import {
  defaultRepositoryRegistryPath,
  resolveRegisteredRepository,
} from "@lervo/repository-registry";

import { hostedLaunchRecordsPath, latestHostedLaunchOfSession } from "./hosted-launch-records.js";
import { resolveHostedSessionAdapter } from "./hosted-session-adapters.js";
import { worktreeOfRecord } from "./workspace-worktree.js";

/**
 * The transcript of `sessionId`, or null when any step fails: no launch record names the session,
 * its repository or worktree is gone, or its provider keeps no transcript Lervo can read. With
 * `sinceMs`, items created before it may be left out, so the read costs what came since.
 */
export async function sessionTranscript(
  sessionId: string,
  sinceMs?: number,
): Promise<AsyncIterable<HostedTranscriptItem> | null> {
  const record = await latestHostedLaunchOfSession(hostedLaunchRecordsPath(), sessionId);
  if (record === null) return null;
  const repository = await resolveRegisteredRepository({
    registryPath: defaultRepositoryRegistryPath(),
    projectId: record.projectId,
  }).catch(() => null);
  if (repository === null) return null;
  const workingDirectory = await worktreeOfRecord(repository.repositoryRoot, record);
  if (workingDirectory === null) return null;
  const adapter = await resolveHostedSessionAdapter(record.provider);
  if (!hasTranscriptReader(adapter)) return null;
  return adapter.readTranscript({
    sessionId,
    workingDirectory,
    ...(sinceMs === undefined ? {} : { sinceMs }),
  });
}
