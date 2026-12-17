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
 * Reads a session's transcript from `sinceMs` on, or null when it cannot. Items created before
 * `sinceMs` may be left out, so the read costs what the session wrote since, never the whole
 * transcript, which runs to gigabytes (pli_03e6289a). Every read names its start.
 */
export type ReadSessionTranscript = (
  sessionId: string,
  sinceMs: number,
) => Promise<AsyncIterable<HostedTranscriptItem> | null>;

/**
 * The transcript of `sessionId` from `sinceMs` on, or null when any step fails: no launch record
 * names the session, its repository or worktree is gone, or its provider keeps no transcript Lervo
 * can read.
 */
export const sessionTranscript: ReadSessionTranscript = async (sessionId, sinceMs) => {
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
  return adapter.readTranscript({ sessionId, workingDirectory, sinceMs });
};
