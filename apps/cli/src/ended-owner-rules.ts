// ADR-0744, "Repeats escalate, for every rule": a break of a rule the owner has since ended asks
// nothing of anyone, so neither an agent's prompt nor the attention report brings it back. The
// turn judgments keep it, and `lervo knowledge rules violations` still lists it. No turn is held and
// no tool call is sent back for it either, so each reads the rules again right before it acts.
import { openReadOnlyKnowledgeStoreStorage } from "@lervo/project-storage";
import { turnSubjectSource } from "@lervo/repository-knowledge";
import {
  agentInstructionSubjects,
  readDeliverableKnowledgeRules,
  type DeliverableKnowledgeRules,
} from "@lervo/repository-knowledge-runtime";

import { withinTerminalDeadline } from "./terminal-hook-budget.js";
import { noLongerApplies } from "./terminal-launch-carried-rules.js";
import type { AgentInstructionsPort } from "./turn-judgment-instructions.js";

type RulesInForce = Pick<
  DeliverableKnowledgeRules,
  "authority" | "rules" | "unreadable" | "emptyHost"
>;

/** The project's owner rules as this host holds them now; it rejects when they cannot be read. */
type OwnerRulesRead = (root: string) => Promise<RulesInForce>;

const readOwnerRules: OwnerRulesRead = async (root) => {
  const storage = await openReadOnlyKnowledgeStoreStorage(root);
  try {
    return await readDeliverableKnowledgeRules(storage, root);
  } finally {
    await storage.close().catch(() => undefined);
  }
};

/** What a line says of a rule that may have ended, so a repeat is never dropped on a guess. */
export const OWNER_RULE_MAY_HAVE_ENDED =
  "Lervo could not read whether this is still in force; if the owner has ended it, nothing here applies.";

/** Whether a rule named by an earlier break still applies; `unknown` when that could not be read. */
export type OwnerRuleStanding = "in_force" | "ended" | "unknown";

/** What a standing is read from: the project's owner rules, and an agent's own instructions. */
export interface StandingReads {
  rules: OwnerRulesRead;
  instructions: AgentInstructionsPort;
}

const STANDING_READS: StandingReads = {
  rules: readOwnerRules,
  instructions: agentInstructionSubjects,
};

/**
 * `reads`, for a hook, which waits at most `withinMs` for each: past that, how what it reads stands
 * is not known.
 */
export function standingReadsWithin(
  withinMs: number,
  reads: StandingReads = STANDING_READS,
): StandingReads {
  const bounded = <Read>(read: () => Promise<Read>) =>
    withinTerminalDeadline(performance.now() + withinMs, "rule_standing", read);
  return {
    rules: (root) => bounded(() => reads.rules(root)),
    instructions: (root, agentId) => bounded(() => reads.instructions(root, agentId)),
  };
}

/**
 * How each instruction of `ruleIds` stands: in force while its agent still has it. A default is
 * named by its text in this checkout, so one absent here may still be in force in another.
 */
async function instructionStandings(
  root: string,
  ruleIds: readonly string[],
  read: AgentInstructionsPort,
): Promise<Map<string, OwnerRuleStanding>> {
  const own = ruleIds.flatMap((ruleId) => {
    const subject = turnSubjectSource(ruleId);
    return subject.source === "agent_instruction" ? [{ ruleId, ...subject }] : [];
  });
  const inForce = new Map(
    await Promise.all(
      [...new Set(own.map((item) => item.agentId))].map(async (agentId) => {
        const subjects = await read(root, agentId).catch(() => null);
        return [agentId, subjects && new Set(subjects.map((item) => item.ruleId))] as const;
      }),
    ),
  );
  return new Map(
    own.map(({ ruleId, agentId, byDefault }): [string, OwnerRuleStanding] => {
      const ids = inForce.get(agentId);
      if (ids?.has(ruleId)) return [ruleId, "in_force"];
      return [ruleId, !ids || byDefault ? "unknown" : "ended"];
    }),
  );
}

/**
 * How each rule of `ruleIds` stands now. The rules are read only when an owner rule is named, and
 * an agent's instructions only when one of them is: a promise with no record is Lervo's own
 * requirement (ADR-0747), which no owner ends.
 */
export async function ownerRuleStandings(
  root: string,
  ruleIds: Iterable<string>,
  reads: StandingReads = STANDING_READS,
): Promise<(ruleId: string) => OwnerRuleStanding> {
  const ids = [...ruleIds];
  const named = ids.some((ruleId) => turnSubjectSource(ruleId).source === "owner_rule");
  const [rules, instructions] = await Promise.all([
    named ? reads.rules(root).catch(() => null) : null,
    instructionStandings(root, ids, reads.instructions),
  ]);
  return (ruleId) => {
    const { source } = turnSubjectSource(ruleId);
    if (source === "lervo_requirement") return "in_force";
    if (source === "agent_instruction") return instructions.get(ruleId) ?? "unknown";
    if (rules === null || rules.emptyHost || rules.unreadable.includes(ruleId)) return "unknown";
    if (!noLongerApplies(rules, ruleId)) return "in_force";
    // Rule files belong to one checkout, so a rule absent from this one may be in force in another.
    const held = rules.rules.some((rule) => rule.ruleId === ruleId);
    return held || rules.authority === "store" ? "ended" : "unknown";
  };
}

/** The items whose rule has not ended, each saying so when that could not be read. */
export function itemsOfRulesInForce<Item extends { ruleId: string; instruction: string }>(
  items: readonly Item[],
  standing: (ruleId: string) => OwnerRuleStanding,
): Item[] {
  return items.flatMap((item) => {
    const now = standing(item.ruleId);
    if (now === "ended") return [];
    return now === "in_force"
      ? [item]
      : [{ ...item, instruction: `${item.instruction} ${OWNER_RULE_MAY_HAVE_ENDED}` }];
  });
}
