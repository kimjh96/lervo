// Reading a delivered turn back from its session's own transcript (Lervo ADE rooms, "Answers
// across a restart"), through the provider's adapter: the core keeps no message text, so the
// transcript is the only place a turn's last message lives once the process that followed it ended.
import { hasTranscriptReader } from "@lervo/adapter-contract";
import {
  defaultRepositoryRegistryPath,
  resolveRegisteredRepository,
} from "@lervo/repository-registry";

import { hostedLaunchRecordsPath, latestHostedLaunchOfSession } from "./hosted-launch-records.js";
import { resolveHostedSessionAdapter } from "./hosted-session-adapters.js";
import { type DeliveredTurnEnd, deliveredTurnEnd } from "./room-recovery.js";
import type { DeliveredTurn } from "./room-routing-state.js";
import { worktreeOfBranch } from "./workspace-start-effects.js";

/**
 * What the transcript of the turn's session says of it, or null when it cannot say: no launch
 * record names the session, its repository or worktree is gone, or its provider keeps no
 * transcript Lervo can read.
 */
export async function readDeliveredTurn(turn: DeliveredTurn): Promise<DeliveredTurnEnd | null> {
  const record = await latestHostedLaunchOfSession(hostedLaunchRecordsPath(), turn.sessionId);
  if (record === null) return null;
  const repository = await resolveRegisteredRepository({
    registryPath: defaultRepositoryRegistryPath(),
    projectId: record.projectId,
  }).catch(() => null);
  if (repository === null) return null;
  const workingDirectory = await worktreeOfBranch(repository.repositoryRoot, record.branch);
  if (workingDirectory === null) return null;
  const adapter = await resolveHostedSessionAdapter(record.provider);
  if (!hasTranscriptReader(adapter)) return null;
  return deliveredTurnEnd(
    adapter.readTranscript({ sessionId: turn.sessionId, workingDirectory }),
    turn.deliveredAtMs,
    turn.digest,
  );
}
