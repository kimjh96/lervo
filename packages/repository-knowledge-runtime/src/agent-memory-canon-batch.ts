import {
  AGENT_MEMORY_CANON_ENTRIES,
  agentMemoryCanonRuleParts,
  type AgentMemoryCanonRule,
} from "@lervo/repository-knowledge";

import {
  agentMemoryCanonKey,
  agentMemoryCanonMissing,
  agentMemoryCanonRuleKey,
  type AgentMemoryCanonState,
} from "./agent-memory-canon-state.js";
import type { StoredAgentMemory } from "./agent-memory-store.js";

/** Which entries the check against canon asks about next, and with which rules. Reads nothing. */
const RETRY_FIRST_MS = 10 * 60_000;
const RETRY_LONGEST_MS = 24 * 3_600_000;

export interface AgentMemoryCanonDue {
  stored: StoredAgentMemory;
  key: string;
  /** The rules in force it was not judged against yet, by key; none once only a release is left. */
  missing: string[];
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
 * it wakes, so it waits behind the others; among the rest the newest goes first.
 */
export function agentMemoryCanonDue(
  state: AgentMemoryCanonState,
  entries: readonly StoredAgentMemory[],
  inForce: ReadonlySet<string>,
  now: Date,
): AgentMemoryCanonDue[] {
  const due = entries.flatMap((stored): AgentMemoryCanonDue[] => {
    const key = agentMemoryCanonKey(stored);
    const failed = state.failed[key];
    if (failed !== undefined && Date.parse(failed.retryAt) > now.getTime()) return [];
    const missing = agentMemoryCanonMissing(state, key, inForce);
    const held = (stored.entry.heldAgainstCanon ?? null) !== null;
    return missing === null || (missing.length === 0 && !held) ? [] : [{ stored, key, missing }];
  });
  const dormant = (item: AgentMemoryCanonDue) =>
    Number((item.stored.entry.dormant ?? null) !== null);
  return due.sort(
    (left, right) =>
      dormant(left) - dormant(right) ||
      Date.parse(right.stored.entry.recordedAt) - Date.parse(left.stored.entry.recordedAt),
  );
}

/** Entries that failed go in smaller calls, so one that breaks a call stops holding others back. */
function largestBatch(state: AgentMemoryCanonState, key: string): number {
  const attempts = state.failed[key]?.attempts ?? 0;
  return Math.max(1, Math.floor(AGENT_MEMORY_CANON_ENTRIES / 2 ** attempts));
}

/**
 * The next call: the rules the first entry due still misses, as many as one call carries, and the
 * other entries due that miss any of them, up to the smallest size one of them allows.
 */
export function nextAgentMemoryCanonBatch(
  state: AgentMemoryCanonState,
  due: readonly AgentMemoryCanonDue[],
  rules: ReadonlyMap<string, AgentMemoryCanonRule>,
): { entries: AgentMemoryCanonDue[]; rules: AgentMemoryCanonRule[] } {
  const missing = new Set(due[0]?.missing);
  const [part = []] = agentMemoryCanonRuleParts(
    [...rules].filter(([key]) => missing.has(key)).map(([, rule]) => rule),
  );
  const asked = new Set(part.map(agentMemoryCanonRuleKey));
  const entries: AgentMemoryCanonDue[] = [];
  let size = AGENT_MEMORY_CANON_ENTRIES;
  for (const item of due) {
    if (!item.missing.some((rule) => asked.has(rule))) continue;
    const allowed = Math.min(size, largestBatch(state, item.key));
    if (entries.length >= allowed) continue;
    size = allowed;
    entries.push(item);
  }
  return { entries, rules: part };
}
