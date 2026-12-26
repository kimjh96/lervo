import {
  agentMemoryCanonHeld,
  agentMemoryCanonKey,
  agentMemoryCanonMissing,
  type AgentMemoryCanonState,
} from "./agent-memory-canon-state.js";
import type { StoredAgentMemory } from "./agent-memory-store.js";

/** Which entries the check against canon is due for, and when one that failed is. Reads nothing. */
const RETRY_FIRST_MS = 10 * 60_000;
const RETRY_LONGEST_MS = 24 * 3_600_000;

export interface AgentMemoryCanonDue {
  stored: StoredAgentMemory;
  key: string;
  /** The rules in force it was not judged against yet, by key; none once only a release is left. */
  missing: string[];
  /** Its last check gave no answer. */
  failedBefore: boolean;
}

/** Records a check that did not finish, and when it runs again: after a doubling wait. */
export function noteAgentMemoryCanonFailure(
  state: AgentMemoryCanonState,
  key: string,
  now: Date,
): void {
  const attempts = (state.failed[key]?.attempts ?? 0) + 1;
  const wait = Math.min(RETRY_FIRST_MS * 2 ** (attempts - 1), RETRY_LONGEST_MS);
  state.failed[key] = { attempts, retryAt: new Date(now.getTime() + wait).toISOString() };
}

/**
 * The entries a check is due for, in the order they are asked. A dormant entry reaches no one until
 * it wakes, so it waits behind the others. Among the rest the one last given to an agent or written
 * goes first: a few entries carry most deliveries, and the newest are seldom among them (ADR-0951).
 */
export function agentMemoryCanonDue(
  state: AgentMemoryCanonState,
  entries: readonly StoredAgentMemory[],
  inForce: ReadonlySet<string>,
  now: Date,
  /** When each entry's text last reached a session, by item ID. */
  reachedAt: ReadonlyMap<string, string>,
): AgentMemoryCanonDue[] {
  const due = entries.flatMap((stored): AgentMemoryCanonDue[] => {
    const key = agentMemoryCanonKey(stored);
    const failed = state.failed[key];
    if (failed !== undefined && Date.parse(failed.retryAt) > now.getTime()) return [];
    const held = agentMemoryCanonHeld(stored);
    const missing = agentMemoryCanonMissing(state, key, held, inForce);
    return missing === null || (missing.length === 0 && !held)
      ? []
      : [{ stored, key, missing, failedBefore: failed !== undefined }];
  });
  const dormant = (item: AgentMemoryCanonDue) =>
    Number((item.stored.entry.dormant ?? null) !== null);
  const lastSeen = ({ stored }: AgentMemoryCanonDue) =>
    Math.max(
      Date.parse(stored.entry.recordedAt),
      Date.parse(reachedAt.get(stored.itemId) ?? stored.entry.recordedAt),
    );
  return due.sort(
    (left, right) => dormant(left) - dormant(right) || lastSeen(right) - lastSeen(left),
  );
}
