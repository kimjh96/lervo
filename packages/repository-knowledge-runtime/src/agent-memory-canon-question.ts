import {
  AGENT_MEMORY_CANON_ENTRIES,
  agentMemoryCanonRuleParts,
  type AgentMemoryCanonRule,
} from "@lervo/repository-knowledge";

import type { AgentMemoryCanonDue } from "./agent-memory-canon-due.js";

/** What one call of the check against canon asks. */
export type AgentMemoryCanonQuestion =
  /** One entry against as many of the rules it misses as a call carries. */
  | { kind: "one_entry"; entry: AgentMemoryCanonDue; rules: readonly AgentMemoryCanonRule[] }
  /** One rule against several entries that miss it (ADR-0996). */
  | { kind: "one_rule"; entries: readonly AgentMemoryCanonDue[]; rule: AgentMemoryCanonRule };

/**
 * The next question about the first entry due. An entry asked alone costs one call for each part of
 * the rules it misses. One that was judged before may cost less by the rule: each rule it misses
 * takes one call that other entries like it share. The way with fewer calls is taken, so a changed
 * rule is asked about many entries at once. A new entry is asked alone, and so is one whose last
 * check gave no answer, so it cannot cost others theirs.
 */
export function nextAgentMemoryCanonQuestion(
  due: readonly AgentMemoryCanonDue[],
  rules: ReadonlyMap<string, AgentMemoryCanonRule>,
): AgentMemoryCanonQuestion {
  const first = due[0]!;
  const missed = new Set(first.missing);
  const parts = agentMemoryCanonRuleParts(
    [...rules].filter(([key]) => missed.has(key)).map(([, rule]) => rule),
  );
  const alone: AgentMemoryCanonQuestion = {
    kind: "one_entry",
    entry: first,
    rules: parts[0] ?? [],
  };
  const sharesCalls = (item: AgentMemoryCanonDue) =>
    !item.failedBefore && item.missing.length < rules.size;
  if (!sharesCalls(first)) return alone;
  const sharing = due.filter(sharesCalls);
  const missing = (key: string) =>
    sharing.filter((item) => item.missing.includes(key)).slice(0, AGENT_MEMORY_CANON_ENTRIES);
  const byRule = first.missing.map((key) => ({ key, entries: missing(key) }));
  const calls = byRule.reduce((sum, { entries }) => sum + 1 / entries.length, 0);
  if (calls >= parts.length) return alone;
  const [{ key, entries }] = byRule as [(typeof byRule)[number]];
  return { kind: "one_rule", entries, rule: rules.get(key)! };
}
