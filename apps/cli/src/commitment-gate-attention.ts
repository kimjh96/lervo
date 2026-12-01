// A `Stop` gate that could not tell whose commitments to check (ADR-0696 part 1): the hosted launch
// records did not read, so no agent is known and no room line can reach a lead. Its
// `agent.commitment.gate_unchecked` events, recorded with no agent, become one operating attention
// item, which the owner sees and the agents' health lines name.
import type { CommitmentGateUncheckedAttentionItemV1 } from "@lervo/application-contract";
import type { ProjectStorage } from "@lervo/project-storage";

/** How long after the last such `Stop` the item stays. */
const WINDOW_MS = 24 * 60 * 60 * 1000;
/** The most records one report reads, newest first. */
const READ_RECORDS = 500;

export interface UnreadableLaunchRecordsGate {
  /** The newest such `Stop`. */
  readonly since: string;
  readonly ageSeconds: number;
  /** How many such `Stop`s the window holds. */
  readonly count: number;
}

/** The gate's agentless unchecked `Stop`s of the last day, or null when there are none. */
export function readCommitmentGateAttention(
  events: ProjectStorage["events"],
  now: Date,
): UnreadableLaunchRecordsGate | null {
  const types = ["agent.commitment.gate_unchecked"];
  const records =
    events.listNewestFirst?.({ types, limit: READ_RECORDS }) ??
    events.list({ types }).slice(-READ_RECORDS).reverse();
  const recent = records
    .map(
      (record) => record.payload as { agentId?: unknown; reason?: unknown; occurredAt?: unknown },
    )
    .filter(
      (payload) =>
        payload.agentId === null &&
        payload.reason === "launch_records_unreadable" &&
        typeof payload.occurredAt === "string" &&
        now.getTime() - Date.parse(payload.occurredAt) < WINDOW_MS,
    )
    .map((payload) => payload.occurredAt as string)
    .sort();
  const since = recent.at(-1);
  if (since === undefined) return null;
  return {
    since,
    ageSeconds: Math.max(0, Math.floor((now.getTime() - Date.parse(since)) / 1000)),
    count: recent.length,
  };
}

/** One owner item while such `Stop`s stand in the window. */
export function commitmentGateAttentionItems(
  found: UnreadableLaunchRecordsGate | null | undefined,
): CommitmentGateUncheckedAttentionItemV1[] {
  if (found === null || found === undefined) return [];
  return [
    {
      schemaVersion: 1,
      kind: "commitment_gate_unchecked",
      itemId: "commitment_gate_unchecked_launch_records_unreadable",
      state: "action_required",
      reason: "launch_records_unreadable",
      since: found.since,
      ageSeconds: found.ageSeconds,
      count: found.count,
      actionOwner: "user",
      requiresUserAction: true,
      blocking: false,
      instruction:
        `Lervo could not read the hosted launch records at ${found.count} agent turn end` +
        `${found.count === 1 ? "" : "s"} in the last 24 hours, the latest at ${found.since}, ` +
        `so it could not tell whose commitments to check and those turns ended unchecked. ` +
        `Check that hosted-launches.json beside the Lervo state is readable and well formed.`,
    },
  ];
}
