// Which rule or lesson a tool call's answer gave in full at a step that changes something: the one
// whose duties a duty check trial asks for (ADR-0974). It chooses nothing that is delivered.
import type { DeliverableKnowledgeRules, DutyEntry } from "@lervo/repository-knowledge-runtime";

import type { ChosenDelivery } from "./terminal-call-steps.js";
import type { TerminalKnowledgeCall } from "./terminal-knowledge-trigger.js";
import type { SessionMemory } from "./terminal-memory-delivery.js";

/** A write or a consequential action; a call that only may write is left out (ADR-0860). */
const changesSomething = (call: TerminalKnowledgeCall) =>
  call.kind === "action" || (call.kind === "write" && call.possible !== true);

/**
 * The first text given in full, in the answer's own order: a step's rules come before its lessons.
 * One named by its title or subject alone is not given, and neither is one whose text is unknown.
 */
export function firstEntryGiven(
  chosen: readonly ChosenDelivery[],
  { rules }: Pick<DeliverableKnowledgeRules, "rules">,
  memory: Pick<SessionMemory, "entries"> | null,
): DutyEntry | null {
  for (const { call, delivery } of chosen) {
    if (!changesSomething(call)) continue;
    const rule = rules.find(({ ruleId }) => ruleId === delivery.loadedRuleIds[0]);
    if (rule !== undefined)
      return {
        kind: "rule",
        id: rule.ruleId,
        title: rule.title,
        contentHash: rule.contentHash,
      };
    const loaded = delivery.observedMemory?.find(({ form }) => form === "text");
    const lesson = memory?.entries.find(({ itemId }) => itemId === loaded?.itemId);
    if (lesson !== undefined)
      return {
        kind: "lesson",
        id: lesson.itemId,
        title: lesson.entry.subject,
        contentHash: lesson.contentHash,
      };
  }
  return null;
}
