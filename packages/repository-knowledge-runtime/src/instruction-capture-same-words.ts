// ADR-0975: one owner message can reach Lervo twice, once through an agent that submits the rule it
// states and once through the background reading of the message. Both write the rule in their own
// words, so its ID differs and it would be stored twice. Before a rule is stored, it is judged
// against the rules already stored from the same messages, and one of them that states all of it
// settles it. The message only finds the rules to compare; it never refuses a rule by itself,
// because one message can state many.
import {
  durableInstructionSameWordsInstruction,
  durableInstructionSameWordsRequest,
  generatedRulePath,
  generatedRuleReader,
  generatedRuleScopePaths,
  listDurableInstructionCandidates,
  MAXIMUM_REPLACED_RULES,
  MAXIMUM_SAME_WORDS_RULES,
  parseDurableInstructionSameWordsResponse,
  storedRuleText,
  type DurableInstructionPlan,
  type GroundedDurableInstruction,
  type SameWordsRule,
} from "@lervo/repository-knowledge";

import {
  newestSaidAt,
  ruleSourcesFrom,
  rulesSaidLater,
  type RuleSource,
  type RuleSourceTurn,
} from "./instruction-capture-rule-source.js";
import { turnsSaidSince } from "./instruction-capture-rule-restated.js";
import { readStoreInstructionPlanning } from "./instruction-store-planning.js";
import type { KnowledgeRuleScopeAsk } from "./knowledge-rule-scope-derive.js";

/** A rule stored from the same messages: in force, or waiting to be applied. */
interface RuleFromSameWords {
  ruleId: string;
  path: string;
  waiting: boolean;
  rule: SameWordsRule;
  source: RuleSource;
}

/**
 * A rule from the same words states this one but still waits to be applied, and this one also ends
 * another rule, so both are stored. The candidate keeps the reason.
 */
const SAME_WORDS_RULE_WAITING = "same_words_rule_waiting";

/** The statement about to be stored, with the plan that stores it. */
export interface PlannedInstruction {
  instruction: GroundedDurableInstruction;
  plan: DurableInstructionPlan;
}

export type SameWordsSettlement =
  /**
   * No rule from these words settles it, so it is stored. The plan is the given one, unless a rule
   * that states it is now named as replaced, or waits and cannot be.
   */
  | ({ status: "clear" } & PlannedInstruction)
  /** This rule from the same words states all of it, so storing it would add nothing. */
  | { status: "stated"; ruleId: string; path: string; waiting: boolean }
  | { status: "deferred" }
  | { status: "failed" };

function comparedRule(content: string): SameWordsRule | null {
  const text = storedRuleText(content);
  const scopePaths = generatedRuleScopePaths(content);
  return text === null || scopePaths === null ? null : { ...text, scopePaths };
}

/** The text a plan stores, read as a stored rule is, so both sides are compared alike. */
function plannedRule(plan: DurableInstructionPlan): SameWordsRule | null {
  const operation = plan.operations[0];
  return operation !== undefined && "content" in operation && typeof operation.content === "string"
    ? comparedRule(operation.content)
    : null;
}

/**
 * The rules stored from these messages that are in force or wait. A rule out of force states nothing
 * now, and neither does one whose text cannot be read. A waiting rule that restates another can
 * still settle without a rule (ADR-0938), so nothing may rest on it.
 */
async function rulesFromSameWords(
  root: string,
  turns: readonly RuleSourceTurn[],
): Promise<RuleFromSameWords[]> {
  const sources = await ruleSourcesFrom(root, turns);
  if (sources.length === 0) return [];
  const store = await readStoreInstructionPlanning(root);
  const readInForce = store?.readTarget ?? generatedRuleReader(root);
  const waiting = new Map(
    (await listDurableInstructionCandidates(root))
      .filter(({ restates }) => restates === undefined)
      .map(({ ruleId, proposedMarkdown }) => [ruleId, proposedMarkdown]),
  );
  const rules: RuleFromSameWords[] = [];
  for (const source of sources) {
    const { ruleId } = source;
    const path = generatedRulePath(ruleId);
    const inForce = await readInForce(path);
    const content = inForce ?? waiting.get(ruleId);
    const rule = content === undefined ? null : comparedRule(content);
    if (rule !== null) rules.push({ ruleId, path, waiting: inForce === null, rule, source });
  }
  return rules;
}

/** Whether storing the statement would change nothing but add a rule `stated` already is. */
function addsNothing(
  plan: DurableInstructionPlan,
  stated: RuleFromSameWords,
  turns: readonly RuleSourceTurn[],
): boolean {
  return (
    plan.replacedPaths.length === 0 &&
    plan.heldReplacementPaths.every((path) => path === stated.path) &&
    turnsSaidSince(stated.source, turns).length === 0
  );
}

/**
 * Judges the statement against every rule from the same words that `seen` does not hold, and adds
 * the judged ones to it, so a caller that asks again just before it stores judges only what another
 * writer stored in between. A statement that also ends another rule, or rests on newer words, is
 * still stored: the rule that states it is then named as replaced, so the conflict check of held
 * rules (ADR-0782) can end it in the same version.
 */
export async function settleSameWordsRule(
  input: PlannedInstruction & {
    repositoryRoot: string;
    turns: readonly RuleSourceTurn[];
    replan: (instruction: GroundedDurableInstruction) => Promise<DurableInstructionPlan>;
    seen: Set<string>;
    ask: KnowledgeRuleScopeAsk;
  },
): Promise<SameWordsSettlement> {
  const { repositoryRoot, turns, seen } = input;
  let { instruction, plan } = input;
  let waitingFound = false;
  const proposed = plannedRule(plan);
  for (;;) {
    const ended = new Set([plan.targetPath, ...plan.replacedPaths]);
    const shown = (proposed === null ? [] : await rulesFromSameWords(repositoryRoot, turns))
      .filter(({ ruleId, path }) => !seen.has(ruleId) && !ended.has(path))
      .slice(0, MAXIMUM_SAME_WORDS_RULES);
    if (proposed === null || shown.length === 0)
      return {
        status: "clear",
        instruction,
        plan: waitingFound
          ? { ...plan, reasonIds: [...plan.reasonIds, SAME_WORDS_RULE_WAITING] }
          : plan,
      };
    const answer = await input.ask({
      stage: "check",
      systemPrompt: durableInstructionSameWordsInstruction,
      request: durableInstructionSameWordsRequest({
        proposed,
        stored: shown.map(({ rule }) => rule),
      }),
    });
    if (answer.status !== "answered") return { status: answer.status };
    let place: number | null;
    try {
      place = parseDurableInstructionSameWordsResponse(answer.value, shown.length);
    } catch (error) {
      // An answer that contradicts itself judged nothing.
      if (error instanceof TypeError) return { status: "failed" };
      throw error;
    }
    for (const { ruleId } of shown) seen.add(ruleId);
    const stated = place === null ? undefined : shown[place];
    if (stated === undefined) continue;
    const { ruleId, path, waiting } = stated;
    if (addsNothing(plan, stated, turns)) return { status: "stated", ruleId, path, waiting };
    if (waiting) {
      waitingFound = true;
      continue;
    }
    const replaces = instruction.replaces ?? [];
    if (plan.heldReplacementPaths.includes(path) || replaces.length >= MAXIMUM_REPLACED_RULES)
      continue;
    // Later words win: older ones never end a rule the owner has stated again since (ADR-0938).
    if ((await rulesSaidLater(repositoryRoot, [ruleId], newestSaidAt(turns))).length > 0) continue;
    const naming = { ...instruction, replaces: [...replaces, path] };
    const replanned = await input.replan(naming);
    // Only the conflict check may end it: it can state more than this statement, and a plan that
    // ends it unchecked (one that keeps its title) would lose the rest. Both rules then stay.
    if (!replanned.heldReplacementPaths.includes(path)) continue;
    instruction = naming;
    plan = replanned;
  }
}
