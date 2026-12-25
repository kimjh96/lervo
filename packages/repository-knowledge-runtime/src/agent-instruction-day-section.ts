// ADR-0852, section 3: the day report's count of each agent's own instructions, per agent, from the
// same judgment entries as the owner rules' counts.
import { turnSubjectSource } from "@lervo/repository-knowledge";

import type { OwnerRuleTurnJudgeCounts } from "./owner-rule-turn-judge-counts.js";
import type { TurnJudgmentEntry } from "./owner-rule-turn-judgments.js";

export interface AgentInstructionSection {
  agents: {
    agentId: string;
    /** Turns that gave the judge at least one of the agent's instructions. */
    turns: number;
    /** Those of them that broke at least one. */
    brokenTurns: number;
    instructions: { instructionId: string; turnJudge: OwnerRuleTurnJudgeCounts }[];
  }[];
  /**
   * Turns of sessions that are no agent's, and so were judged against no agent's instructions. A
   * turn whose agent could not be read is unchecked and is not counted here.
   */
  turnsWithoutAgent: number;
}

/** The section over the day's `entries`, whose counts per subject are `counts`. */
export function agentInstructionSection(
  entries: readonly Pick<TurnJudgmentEntry, "agentId" | "rules" | "reason">[],
  counts: ReadonlyMap<string, OwnerRuleTurnJudgeCounts>,
): AgentInstructionSection {
  const agents = new Map<string, AgentInstructionSection["agents"][number]>();
  for (const [ruleId, turnJudge] of [...counts].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const subject = turnSubjectSource(ruleId);
    if (subject.source !== "agent_instruction") continue;
    const { agentId, instructionId } = subject;
    const agent = agents.get(agentId) ?? { agentId, turns: 0, brokenTurns: 0, instructions: [] };
    agent.instructions.push({ instructionId, turnJudge });
    agents.set(agentId, agent);
  }
  for (const entry of entries) {
    const given = entry.rules.filter(
      ({ ruleId }) => turnSubjectSource(ruleId).source === "agent_instruction",
    );
    const agent = entry.agentId === null ? undefined : agents.get(entry.agentId);
    if (given.length === 0 || agent === undefined) continue;
    agent.turns += 1;
    if (given.some(({ result }) => result === "violated")) agent.brokenTurns += 1;
  }
  return {
    agents: [...agents.values()],
    turnsWithoutAgent: entries.filter(
      (entry) => entry.agentId === null && entry.reason !== "agent_unreadable",
    ).length,
  };
}
