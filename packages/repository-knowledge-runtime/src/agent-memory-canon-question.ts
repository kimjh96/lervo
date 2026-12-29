import {
  AGENT_MEMORY_CANON_ENTRIES,
  agentMemoryCanonInstruction,
  agentMemoryCanonOneRuleInstruction,
  agentMemoryCanonOneRuleRequest,
  agentMemoryCanonRequest,
  agentMemoryCanonRuleParts,
  agentMemoryCanonSharedRules,
  parseAgentMemoryCanonOneRuleResponse,
  parseAgentMemoryCanonResponse,
  type AgentMemoryCanonRule,
} from "@lervo/repository-knowledge";

import type { AgentMemoryCanonDue } from "./agent-memory-canon-due.js";
import { agentMemoryCanonRuleKey, type AgentMemoryCanonState } from "./agent-memory-canon-state.js";

/** What one call of the check against canon asks. */
export type AgentMemoryCanonQuestion =
  /** One entry against as many of the rules it misses as a call carries. */
  | { kind: "one_entry"; entry: AgentMemoryCanonDue; rules: readonly AgentMemoryCanonRule[] }
  /** One rule against several entries that miss it (ADR-0996). */
  | { kind: "one_rule"; entries: readonly AgentMemoryCanonDue[]; rule: AgentMemoryCanonRule };

/**
 * The next question. A rule suspected to decide an entry differently is asked about with nothing
 * else, before any other question: calls about several entries are wrong too often to hold an entry
 * by, and until the answer it is given out unchecked or held without cause (ADR-1062). There are few,
 * and each call settles or puts off one.
 *
 * Otherwise the question is about the first entry due. An entry asked alone costs one call for each part of
 * the rules it misses. One that was judged before may cost less by the rule: each rule it misses
 * takes one call that other entries like it share. The way with fewer calls is taken, so a changed
 * rule is asked about many entries at once. A new entry is asked alone, and so is one whose last
 * check gave no answer, so it cannot cost others theirs. A rule only one entry shares is asked in the
 * words for one entry, whose answer needs no second question. No call carries more than `most` entries.
 */
export function nextAgentMemoryCanonQuestion(
  due: readonly AgentMemoryCanonDue[],
  rules: ReadonlyMap<string, AgentMemoryCanonRule>,
  most: number,
): AgentMemoryCanonQuestion {
  const suspect = due.find((item) => item.suspected.length > 0);
  if (suspect !== undefined)
    return { kind: "one_entry", entry: suspect, rules: [rules.get(suspect.suspected[0]!)!] };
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
    sharing.filter((item) => item.missing.includes(key)).slice(0, most);
  const byRule = first.missing.map((key) => ({ key, entries: missing(key) }));
  const calls = byRule.reduce((sum, { entries }) => sum + 1 / entries.length, 0);
  if (calls >= parts.length) return alone;
  const [{ key, entries }] = byRule as [(typeof byRule)[number]];
  const rule = rules.get(key)!;
  return entries.length === 1
    ? { kind: "one_entry", entry: first, rules: [rule] }
    : { kind: "one_rule", entries, rule };
}

/** The entries one call carries, whichever way it asks about them. */
export const agentMemoryCanonCarried = (
  question: AgentMemoryCanonQuestion,
): readonly AgentMemoryCanonDue[] =>
  question.kind === "one_entry" ? [question.entry] : question.entries;

/** The most entries the next call may carry. */
export const agentMemoryCanonMostEntries = ({ mostEntries }: AgentMemoryCanonState): number =>
  Math.min(mostEntries ?? AGENT_MEMORY_CANON_ENTRIES, AGENT_MEMORY_CANON_ENTRIES);

/**
 * Sets the most entries the next call may carry from how this one went. A call for several entries
 * without an answer halves what it carried, so a few calls reach the entry that costs the others
 * their answer. An answered call allows twice what it carried, and never less than was allowed.
 */
export function noteAgentMemoryCanonMostEntries(
  state: AgentMemoryCanonState,
  question: AgentMemoryCanonQuestion,
  answered: boolean,
): void {
  const carried = agentMemoryCanonCarried(question).length;
  if (answered) state.mostEntries = Math.max(agentMemoryCanonMostEntries(state), carried * 2);
  else if (carried > 1) state.mostEntries = Math.floor(carried / 2);
  if (agentMemoryCanonMostEntries(state) === AGENT_MEMORY_CANON_ENTRIES) delete state.mostEntries;
}

const askedText = ({ stored: { entry } }: AgentMemoryCanonDue) => ({
  kind: entry.kind,
  subject: entry.subject,
  text: entry.text,
});

/** A question as its call sends and reads it: one verdict for each entry it asks about. */
export function agentMemoryCanonWording(question: AgentMemoryCanonQuestion) {
  if (question.kind === "one_entry") {
    const { entry, rules } = question;
    const known = new Set(rules.map((rule) => rule.ruleId));
    return {
      asks: [entry.key, rules.map(agentMemoryCanonRuleKey)],
      systemPrompt: agentMemoryCanonInstruction,
      sharedContext: agentMemoryCanonSharedRules(rules),
      request: () => agentMemoryCanonRequest(askedText(entry)),
      read: (value: unknown) => [parseAgentMemoryCanonResponse(value, known)],
    };
  }
  const { entries, rule } = question;
  return {
    asks: [entries.map((item) => item.key), agentMemoryCanonRuleKey(rule)],
    systemPrompt: agentMemoryCanonOneRuleInstruction,
    // Its one rule is short and seldom asked about again, so nothing is worth sharing.
    sharedContext: undefined,
    request: () => agentMemoryCanonOneRuleRequest({ entries: entries.map(askedText), rule }),
    read: (value: unknown) =>
      parseAgentMemoryCanonOneRuleResponse(value, entries.length, rule.ruleId),
  };
}
