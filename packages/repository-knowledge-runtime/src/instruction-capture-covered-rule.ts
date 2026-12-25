// ADR-0938: the owner's words that the reading calls covered state a rule again without carrying
// its text, so only the rule the reading names tells which one. A name alone proves nothing: the
// independent check compares the named rule's own text with the words, and only its agreement
// lets the words date the rule. Without that the words are still covered, and why the rule took no
// new time is kept with the settled turn.
import {
  catalogRuleTexts,
  generatedRuleScopePaths,
  storedRuleText,
  type DurableInstructionCatalogInspection,
  type InstructionCaptureAssessment,
} from "@lervo/repository-knowledge";

import type { InstructionCaptureContext } from "./instruction-capture-assessment.js";
import { crossCheckCapturedInstruction } from "./instruction-capture-cross-check.js";
import type { QueuedInstructionCapture } from "./instruction-capture-queue.js";
import { ruleSourceCheck } from "./instruction-capture-rule-check.js";
import { keepRestatedOwnerWords, turnsSaidSince } from "./instruction-capture-rule-restated.js";
import {
  newestSaidAt,
  readRuleSource,
  rulePathsSaidAfter,
  type RuleSourceTurn,
} from "./instruction-capture-rule-source.js";
import { sourceTurns } from "./instruction-capture-source-turns.js";
import type { CoveredRuleUnknown, InstructionCaptureState } from "./instruction-capture-state.js";
import { generatedRuleIdOf, type StoreInstructionPlanning } from "./instruction-store-planning.js";

/** Settles covered words, dating the rule in force they state again when the check confirms it. */
export async function settleCoveredRule(input: {
  context: InstructionCaptureContext;
  capture: QueuedInstructionCapture;
  assessment: InstructionCaptureAssessment;
  catalog: DurableInstructionCatalogInspection;
  state: InstructionCaptureState;
  store: StoreInstructionPlanning | null;
  readRule: (path: string) => Promise<string | null>;
  now: Date;
}): Promise<"covered" | CoveredRuleUnknown | "retry" | { deferred: string }> {
  const { assessment, capture, catalog, store } = input;
  const root = input.context.storage.paths.repositoryRoot;
  const path = assessment.coveredBy ?? null;
  const ruleId = path === null ? undefined : generatedRuleIdOf(path);
  if (path === null || ruleId === undefined) return "covered_rule_unnamed";
  const content = await (store?.readTarget ?? input.readRule)(path);
  const rule = content === null ? null : storedRuleText(content);
  const scopePaths = content === null ? null : generatedRuleScopePaths(content);
  if (rule === null || scopePaths === null) return "covered_rule_not_in_force";
  const turns = await sourceTurns(root, capture, input.now);
  // Words the rule's source already holds, or none said later, add nothing, so nothing is asked.
  if (turnsSaidSince(await readRuleSource(root, ruleId), turns).length === 0) return "covered";
  const check = await crossCheckCapturedInstruction({
    context: input.context,
    capture,
    instruction: {
      ...assessment.durableInstruction,
      ...rule,
      exceptions: [...rule.exceptions],
      scope: { kind: scopePaths.length === 0 ? "repository" : "paths", paths: scopePaths },
      replaces: [],
    },
    replacedPaths: [],
    laterPaths: await rulePathsSaidAfter(root, newestSaidAt(turns)),
    catalogEntries: catalog.semanticCatalog.canonicalInstructions.entries,
    ruleTexts: catalogRuleTexts(catalog),
    readRule: input.readRule,
    sourceRevision: catalog.sourceSnapshotId,
  });
  if (check.status === "deferred") return { deferred: check.reason };
  if (check.status === "failed") return "retry";
  input.state.budget.tokensToday += check.tokens;
  if (check.status !== "agree") return "covered_rule_unconfirmed";
  const { statement, exceptions } = rule;
  const agreed = { ...check, verdict: check.status };
  return keepRuleStatedAgain(root, {
    ruleId,
    statement,
    exceptions,
    turns,
    check: agreed,
    now: input.now,
  });
}

/** Dates a rule in force by the owner's words the check agreed state it again, with what it compared. */
export async function keepRuleStatedAgain(
  root: string,
  input: {
    ruleId: string;
    statement: string;
    exceptions: readonly string[];
    turns: readonly RuleSourceTurn[];
    check: Parameters<typeof ruleSourceCheck>[1];
    now: Date;
  },
): Promise<"covered"> {
  const check = ruleSourceCheck("stated_again", input.check, input.now);
  await keepRestatedOwnerWords(root, { ...input, quotes: [], check });
  return "covered";
}
