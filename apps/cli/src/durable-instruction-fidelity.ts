// The independent check that a rule an agent submitted says what the owner said (ADR-0561).
import {
  replacedRuleTexts,
  type CitedSectionText,
  type DurableInstructionCrossCheckVerdict,
  type GroundedDurableInstruction,
  type LaterRuleConflict,
  type ReplacedRuleText,
} from "@lervo/repository-knowledge";
import {
  LATER_WORDS_CONFLICT,
  newestSaidAt,
  rulePathsSaidAfter,
  type ProposedOwnerRule,
} from "@lervo/repository-knowledge-runtime";

import type { OwnerRuleWords } from "./durable-instruction-owner-words.js";
import type { CliServices } from "./types.js";

/** Marks a reason the independent check gave, apart from the grounding's classification. */
const CHECK_REASON_PREFIX = "cross_check.";

/**
 * Every rule needs an independent agreeing check, whatever its wording: a title or an exception can
 * say what the owner never did, and the owner's words can be a question. The check sees the quoted
 * sentences and what can change their meaning. Only when it says the rest could matter too does it
 * see the whole turn.
 */
export async function checkFidelity(input: {
  provider: "codex" | "claude";
  owner: OwnerRuleWords;
  instruction: GroundedDurableInstruction;
  replaces: readonly ReplacedRuleText[];
  /** Rules the owner stated after these words; the rule must not contradict them. */
  laterRules: readonly ReplacedRuleText[];
  /** ADR-0809: sections the owner's words adopt; the rule must state what both say together. */
  citedSections?: readonly CitedSectionText[];
  services: Pick<CliServices, "crossCheckDurableInstruction">;
}): Promise<
  | { fidelity: "cross_checked"; verdict: DurableInstructionCrossCheckVerdict }
  | {
      reasonId: string;
      checkReasonIds?: string[];
      /** ADR-1084: the later rules the check named; set only when they are why it refused. */
      laterConflicts?: readonly LaterRuleConflict[];
      statesNoRule?: boolean;
    }
> {
  const { owner } = input;
  const { corrects } = owner;
  const ask = (ownerText: string, ownerTextOmitted: boolean) =>
    input.services.crossCheckDurableInstruction({
      provider: input.provider,
      ownerText,
      // The words kept beside a corrected rule may be less than the owner's whole message.
      ownerTextOmitted: ownerTextOmitted || corrects !== undefined,
      precedingAgentTurn: owner.precedingAgentTurn,
      earlierTurns: owner.earlierTurns,
      ...(owner.quotes.length === 0 ? {} : { ownerQuotes: owner.quotes }),
      instruction: input.instruction,
      replaces: input.replaces,
      laterRules: input.laterRules,
      ...(input.citedSections === undefined || input.citedSections.length === 0
        ? {}
        : { citedSections: input.citedSections }),
      ...(corrects === undefined ? {} : { corrects: { path: corrects.path, text: corrects.text } }),
    });
  try {
    let verdict = await ask(owner.excerpt ?? owner.text, owner.excerpt !== null);
    if (verdict.verdict === "unclear" && owner.excerpt !== null)
      verdict = await ask(owner.text, false);
    if (verdict.verdict === "agree") return { fidelity: "cross_checked", verdict };
    // The check's own reasons are kept with the refusal (pli_63203b82), marked as the check's, so
    // whoever submitted the rule sees what to correct, such as an obligation given to another
    // actor.
    const checkReasonIds = verdict.reasonIds.map((id) => `${CHECK_REASON_PREFIX}${id}`);
    // The owner's later words win, so the rule is held as such, not as a wrong restatement.
    return verdict.reasonIds.includes(LATER_WORDS_CONFLICT)
      ? {
          reasonId: "later_owner_words_kept",
          checkReasonIds,
          laterConflicts: verdict.laterConflicts ?? [],
        }
      : {
          reasonId: "cross_check_disagreed",
          checkReasonIds,
          statesNoRule: verdict.statesNoRule === true,
        };
  } catch {
    return { reasonId: "cross_check_unavailable" };
  }
}

/** When the owner said the newest of the words a rule rests on; null when it is not known. */
export function ownerSaidAt(owner: OwnerRuleWords): string | null {
  return newestSaidAt(owner.turns);
}

/** The text of each rule the owner stated after these words, for the check to compare. */
export async function laterRuleTexts(
  input: { repositoryRoot: string; owner: OwnerRuleWords },
  catalog: ReadonlyArray<{ path: string; excerpt: string }>,
): Promise<ReplacedRuleText[]> {
  const paths = await rulePathsSaidAfter(input.repositoryRoot, ownerSaidAt(input.owner));
  return replacedRuleTexts(paths, catalog).filter((rule) => rule.text !== null);
}

/** What the check refused the first time: its reasons, the rule's text, and the held reasons. */
export interface RefusedRestatement {
  refusedFor: readonly string[];
  text: string;
  proposed: ProposedOwnerRule;
  reasonIds: string[];
}

export const ruleText = (rule: GroundedDurableInstruction) =>
  JSON.stringify([rule.title, rule.statement, rule.exceptions]);

/**
 * As capture does (ADR-0561), owner words whose restatement the check refused are restated once
 * more, with the check's reasons, before the rule is held. When the check says the words state no
 * rule at all (its `statesNoRule` field, never a match on its reason IDs), the rule is held at
 * once: grounding again would only be pushed to write one.
 */
export function restateAgain(
  firstQuotedAttempt: boolean,
  fidelity: { reasonId: string; checkReasonIds?: string[]; statesNoRule?: boolean },
  refused: Omit<RefusedRestatement, "refusedFor">,
): RefusedRestatement | null {
  return firstQuotedAttempt &&
    fidelity.reasonId === "cross_check_disagreed" &&
    fidelity.statesNoRule !== true
    ? { ...refused, refusedFor: fidelity.checkReasonIds ?? [] }
    : null;
}
