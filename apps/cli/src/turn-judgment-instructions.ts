// ADR-0852, section 3: the agent's own instructions in force join the owner rules a judgment is
// given when a turn ends, at a first `Stop` and at a second one.
import type { agentInstructionSubjects } from "@lervo/repository-knowledge-runtime";

import type { TurnJudgmentRule } from "./turn-judgment-rules.js";

/** The subjects of an agent's instructions in force; it rejects when they cannot be read. */
export type AgentInstructionsPort = typeof agentInstructionSubjects;

interface JudgedRules {
  selected: TurnJudgmentRule[];
  byId: Map<string, TurnJudgmentRule>;
}

/**
 * The owner rules `rules` reads, with the instructions of `agentId`, none when the session's agent
 * is not known. Null when either could not be read: a turn is never judged against part of what its
 * agent was given.
 */
export async function withAgentInstructions(
  instructions: AgentInstructionsPort,
  given: { root: string; agentId: string | null },
  rules: Promise<JudgedRules | null>,
): Promise<JudgedRules | null> {
  const [owner, own] = await Promise.all([
    rules,
    instructions(given.root, given.agentId).catch(() => null),
  ]);
  if (owner === null || own === null) return null;
  return {
    selected: [...owner.selected, ...own],
    byId: new Map([...owner.byId, ...own.map((subject) => [subject.ruleId, subject] as const)]),
  };
}
