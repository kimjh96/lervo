// ADR-0852, section 3: the instructions in force for a turn's agent, as the turn judgment is given
// them. The hooks and the resident read them here, so a turn is judged against the same subjects
// whichever judges it.
import { readAgentInstructionsInForce } from "@lervo/agent-workforce";
import { agentInstructionSubject, turnSubjectSource } from "@lervo/repository-knowledge";

import type { TurnJudgmentEntry } from "./owner-rule-turn-judgments.js";

export type AgentInstructionSubject = ReturnType<typeof agentInstructionSubject>;

/**
 * The subjects of `agentId`'s instructions in force; none when the turn's agent is not known. A
 * registry that cannot be read rejects: a turn is never judged as if its agent had no instructions.
 */
export async function agentInstructionSubjects(
  repositoryRoot: string,
  agentId: string | null,
): Promise<AgentInstructionSubject[]> {
  if (agentId === null) return [];
  return (await readAgentInstructionsInForce(repositoryRoot, agentId)).map(agentInstructionSubject);
}

/**
 * The instructions a turn is judged against again: those it recorded that are still in force, or
 * all in force when it recorded no rule, and those in `also`, which its hold named. An entry that
 * recorded rules and no instruction was judged before instructions were, and reads none.
 */
export async function recordedInstructions(
  repositoryRoot: string,
  entry: Pick<TurnJudgmentEntry, "agentId" | "rules">,
  also: readonly string[],
  read: typeof agentInstructionSubjects = agentInstructionSubjects,
): Promise<AgentInstructionSubject[]> {
  const every = entry.rules.length === 0;
  const named = new Set([...entry.rules.map((rule) => rule.ruleId), ...also]);
  const wanted = [...named].some((id) => turnSubjectSource(id).source === "agent_instruction");
  if (!every && !wanted) return [];
  const subjects = await read(repositoryRoot, entry.agentId);
  return every ? subjects : subjects.filter((subject) => named.has(subject.ruleId));
}
