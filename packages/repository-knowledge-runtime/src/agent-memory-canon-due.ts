import {
  agentMemoryCanonHeld,
  agentMemoryCanonKey,
  agentMemoryCanonMissing,
  agentMemoryCanonSuspected,
  type AgentMemoryCanonState,
} from "./agent-memory-canon-state.js";
import { failedOnceMore, waitsToRetry } from "./agent-memory-retry.js";
import type { StoredAgentMemory } from "./agent-memory-store.js";

/** Which entries the check against canon is due for, and when one that failed is. Reads nothing. */
/**
 * ADR-1079: an entry no call asked about yet is asked while it is this fresh, by when it was written
 * or its text last reached a session. Past it, it waits until its text reaches one again.
 */
const FRESH_MS = 3 * 24 * 3_600_000;

export interface AgentMemoryCanonDue {
  stored: StoredAgentMemory;
  key: string;
  /** The rules in force it was not judged against yet, by key; none once only a release is left. */
  missing: string[];
  /** Those of `missing` a call about several entries said decide it differently. */
  suspected: string[];
  /** Its last check gave no answer. */
  failedBefore: boolean;
}

/** Brings what an entry still misses up to date with the state. */
export function refreshAgentMemoryCanonDue(
  state: AgentMemoryCanonState,
  item: AgentMemoryCanonDue,
  inForce: ReadonlySet<string>,
): void {
  const { key, stored } = item;
  item.missing = agentMemoryCanonMissing(state, key, agentMemoryCanonHeld(stored), inForce) ?? [];
  const suspected = new Set(agentMemoryCanonSuspected(state, key));
  item.suspected = item.missing.filter((rule) => suspected.has(rule));
}

/** Records a check that did not finish, and when it runs again: after a doubling wait. */
export function noteAgentMemoryCanonFailure(
  state: AgentMemoryCanonState,
  key: string,
  now: Date,
): void {
  state.failed[key] = failedOnceMore(state.failed[key], now);
}

/** What is known of who reads entries now. */
interface AgentMemoryReaders {
  now: number;
  /** When each entry's text last reached a session, by item ID; undefined when it is not known to. */
  reached: (stored: StoredAgentMemory) => number | undefined;
  /** The agents whose session starts gave the text of an entry of theirs lately (ADR-1092). */
  startsReach: ReadonlySet<string>;
}

/**
 * Whether nothing but its own agent's session start is sure to give the entry out: it names no path
 * and no action that would bring it later. A prompt that names its subject, a commit, or an anchor of
 * it can bring it too; it then comes marked as unchecked and is due. A lesson that rose is offered to
 * others and is none of these.
 */
const onlyAtStart = ({ entry }: StoredAgentMemory): boolean =>
  entry.level === "agent" && entry.scope.paths.length === 0 && entry.scope.actions.length === 0;

function agentMemoryReaders(
  entries: readonly StoredAgentMemory[],
  reachedAt: ReadonlyMap<string, string>,
  now: Date,
): AgentMemoryReaders {
  const reached = ({ itemId }: StoredAgentMemory) => {
    const at = reachedAt.get(itemId);
    return at === undefined ? undefined : Date.parse(at);
  };
  const startsReach = new Set(
    entries
      .filter((stored) => onlyAtStart(stored) && now.getTime() - (reached(stored) ?? 0) <= FRESH_MS)
      .map(({ entry }) => entry.agentId),
  );
  return { now: now.getTime(), reached, startsReach };
}

/**
 * Whether nothing would come of a question now, because no agent reads the entry: it is dormant, or
 * it was never asked about and either has reached no one for long or can reach no one but by its
 * agent's session starts, which give out no such text now. An entry some rules were judged for
 * goes on, since a changed rule is asked about many of them in one call, and so does a held one,
 * which is never delivered and would otherwise stay held for good.
 */
function waitsForReader(
  state: AgentMemoryCanonState,
  { stored, key }: AgentMemoryCanonDue,
  readers: AgentMemoryReaders,
): boolean {
  if ((stored.entry.dormant ?? null) !== null) return true;
  if (state.judged[key] !== undefined || agentMemoryCanonHeld(stored)) return false;
  const written = Date.parse(stored.entry.recordedAt);
  const reached = readers.reached(stored);
  if (readers.now - Math.max(written, reached ?? written) > FRESH_MS) return true;
  const readSinceWritten = reached !== undefined && reached >= written;
  return onlyAtStart(stored) && !readSinceWritten && !readers.startsReach.has(stored.entry.agentId);
}

/**
 * The entries a check is due for, in the order they are asked, and how many wait until an agent
 * reads them (ADR-1079, ADR-1092). The one last given to an agent or written goes first: a few
 * entries carry most deliveries, and the newest are seldom among them (ADR-0951).
 */
export function agentMemoryCanonDue(
  state: AgentMemoryCanonState,
  entries: readonly StoredAgentMemory[],
  inForce: ReadonlySet<string>,
  now: Date,
  /** When each entry's text last reached a session, by item ID. */
  reachedAt: ReadonlyMap<string, string>,
): { due: AgentMemoryCanonDue[]; waiting: number } {
  const readers = agentMemoryReaders(entries, reachedAt, now);
  const lastSeen = ({ stored }: AgentMemoryCanonDue) => {
    const written = Date.parse(stored.entry.recordedAt);
    return Math.max(written, readers.reached(stored) ?? written);
  };
  let waiting = 0;
  const due = entries.flatMap((stored): AgentMemoryCanonDue[] => {
    const key = agentMemoryCanonKey(stored);
    const failed = state.failed[key];
    if (waitsToRetry(failed, now)) return [];
    const held = agentMemoryCanonHeld(stored);
    const missing = agentMemoryCanonMissing(state, key, held, inForce);
    if (missing === null || (missing.length === 0 && !held)) return [];
    const item = { stored, key, missing, suspected: [], failedBefore: failed !== undefined };
    // A release asks no one, so it waits for no one.
    if (missing.length > 0 && waitsForReader(state, item, readers)) {
      waiting += 1;
      return [];
    }
    refreshAgentMemoryCanonDue(state, item, inForce);
    return [item];
  });
  return { due: due.sort((left, right) => lastSeen(right) - lastSeen(left)), waiting };
}
