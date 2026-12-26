// How a judged subject is named to who reads of its break: an owner rule, an agent's own
// instruction (ADR-0852, section 3), or Lervo's promise requirement (ADR-0747), and where its text
// is read. Every message about a break takes its words here, so none calls an instruction a rule.
import { turnSubjectSource } from "@lervo/repository-knowledge";

/** What the subject is called. */
export function subjectName(ruleId: string): string {
  const subject = turnSubjectSource(ruleId);
  if (subject.source === "owner_rule") return `owner rule ${ruleId}`;
  return subject.source === "lervo_requirement"
    ? "Lervo's promise requirement"
    : `the instruction ${subject.instructionId} given to ${subject.agentId} alone`;
}

/** What an agent did when it broke the subject, after the agent's name. */
export function subjectBroken(ruleId: string): string {
  return turnSubjectSource(ruleId).source === "lervo_requirement"
    ? "ended a turn promising work no open work record covered"
    : `broke ${subjectName(ruleId)}`;
}

/** The command that shows the subject's text; null for Lervo's requirement, which has none. */
export function subjectReadCommand(ruleId: string): string | null {
  const subject = turnSubjectSource(ruleId);
  if (subject.source === "owner_rule") return `lervo knowledge rules show ${ruleId}`;
  return subject.source === "lervo_requirement"
    ? null
    : `lervo agent instructions list --agent ${subject.agentId}`;
}

/** The kinds of subject among `ruleIds`, as a sentence names them. */
export function subjectKinds(ruleIds: Iterable<string>): string {
  const sources = new Set([...ruleIds].map((ruleId) => turnSubjectSource(ruleId).source));
  return [
    ...(sources.has("owner_rule") ? ["owner rules"] : []),
    ...(sources.has("agent_instruction") ? ["this agent's own instructions"] : []),
    ...(sources.has("lervo_requirement") ? ["Lervo's promise requirement"] : []),
  ].join(" and ");
}

/** How many subjects a sentence says were broken: one by its kind, more by their number. */
export function brokenCount(ruleIds: readonly string[]): string {
  const instructions = ruleIds.filter(
    (ruleId) => turnSubjectSource(ruleId).source === "agent_instruction",
  ).length;
  if (ruleIds.length === 1)
    return instructions === 1 ? "one of your own instructions" : "an owner rule";
  if (instructions === 0) return `${ruleIds.length} owner rules`;
  return instructions === ruleIds.length
    ? `${instructions} of your own instructions`
    : `${ruleIds.length} owner rules and instructions of your own`;
}

/** `words` as a sentence starts with them. */
export const sentenceStart = (words: string): string =>
  `${words.slice(0, 1).toUpperCase()}${words.slice(1)}`;
