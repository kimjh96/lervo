// Reading a delivered turn back from its session's own transcript (Lervo ADE rooms, "Answers
// across a restart"), and a held message from its sender's, through the provider's adapter: the
// core keeps no message text, so the transcript is the only place a message lives once the process
// that followed it ended.
import { hasTranscriptReader, type HostedTranscriptItem } from "@lervo/adapter-contract";
import {
  defaultRepositoryRegistryPath,
  resolveRegisteredRepository,
} from "@lervo/repository-registry";

import { hostedLaunchRecordsPath, latestHostedLaunchOfSession } from "./hosted-launch-records.js";
import { resolveHostedSessionAdapter } from "./hosted-session-adapters.js";
import { deliveryDigest } from "./room-envelope.js";
import type { ExchangeHold } from "./room-exchange-state.js";
import { type DeliveredTurnEnd, deliveredTurnEnd } from "./room-recovery.js";
import type { DeliveredTurn } from "./room-routing-state.js";
import { worktreeOfRecord } from "./workspace-worktree.js";

/** The transcript of a session, through its provider's adapter, or null when Lervo cannot read it. */
async function transcriptOf(
  sessionId: string,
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
  return adapter.readTranscript({ sessionId, workingDirectory });
}

/**
 * What the transcript of the turn's session says of it, or null when it cannot say: no launch
 * record names the session, its repository or worktree is gone, or its provider keeps no
 * transcript Lervo can read.
 */
export async function readDeliveredTurn(turn: DeliveredTurn): Promise<DeliveredTurnEnd | null> {
  const items = await transcriptOf(turn.sessionId);
  return items === null ? null : deliveredTurnEnd(items, turn.deliveredAtMs, turn.digest);
}

/**
 * A message the exchange held (Lervo ADE rooms, "Bounds"), read back after a restart from its
 * sender's transcript: the sender's last message with the held digest, or null when none reads.
 */
export async function readHeldMessage(hold: ExchangeHold): Promise<string | null> {
  if (hold.fromSessionId === undefined) return null;
  const items = await transcriptOf(hold.fromSessionId);
  if (items === null) return null;
  let found: string | null = null;
  for await (const item of items)
    if (
      item.content.kind === "agent_message" &&
      deliveryDigest(item.content.text) === hold.messageDigest
    )
      found = item.content.text;
  return found;
}
