// The rules one call of a terminal knowledge answer selects, in the room the answer leaves it
// (delivery, "What is delivered"; ADR-0719, ADR-0823).
import {
  knowledgeRuleRepositoryWide,
  selectKnowledgeDelivery,
  type KnowledgeDeliveryTrigger,
} from "@lervo/repository-knowledge";
import type { DeliverableKnowledgeRules } from "@lervo/repository-knowledge-runtime";

import type { TerminalKnowledgeSession } from "./terminal-knowledge-session.js";

/** The room a terminal knowledge answer gives its calls' rules. */
export interface TerminalCallRoom {
  characterLimit: number;
  /**
   * Room for the rules that apply to every action, which are never left out for space: what does
   * not fit comes with the next delivery (ADR-0719). Defaults to `characterLimit`.
   */
  repositoryWideCharacterLimit?: number;
  /**
   * The provider's whole answer less what the hook adds after it: a write or an action denied for
   * its rules carries as many as fit in it (ADR-0823). Defaults to `characterLimit`.
   */
  wholeCharacterLimit?: number;
  /**
   * Where the answer's text ends for the documents that name its files (ADR-1022): the provider's
   * whole answer less what the hook adds after it. Defaults to `characterLimit`.
   */
  governingCharacterLimit?: number;
  /**
   * At a session start whose part handlers carry the rules that apply to every action: the start
   * leaves those rules to them. They count as delivered only by the evidence each part leaves,
   * which the session's next delivery takes (ADR-0719).
   */
  partHandlersCarry?: boolean;
  /** The largest answer the provider takes whole; a longer rule for every action is named. */
  answerCharacterLimit?: number;
  /**
   * The room all of this knowledge has in an answer that carries more (ADR-0919). A rule for every
   * action that passes it comes with the next delivery and is not recorded as delivered here.
   */
  textCharacterLimit?: number;
}

/** The length of the answer `texts` make so far, joined as the answer joins them. */
export const answerLength = (texts: readonly string[]) =>
  texts.filter((text) => text !== "").join("\n\n").length;

/**
 * The rules one call selects, after the answer's earlier calls: a session start whose part
 * handlers carry the rules for every reply leaves those out, and what earlier calls took comes
 * out of the answer's room first (ADR-0823).
 */
export function callSelection(
  input: TerminalCallRoom,
  rules: DeliverableKnowledgeRules,
  callTrigger: KnowledgeDeliveryTrigger,
  versionLine: string,
  session: TerminalKnowledgeSession,
  texts: readonly string[],
) {
  return selectKnowledgeDelivery({
    header: versionLine,
    rules:
      input.partHandlersCarry === true && callTrigger.kind === "session_start"
        ? rules.rules.filter((rule) => !knowledgeRuleRepositoryWide(rule))
        : rules.rules,
    trigger: callTrigger,
    actor: { role: null, phase: null },
    session,
    characterLimit: input.characterLimit,
    repositoryWideCharacterLimit: input.repositoryWideCharacterLimit ?? input.characterLimit,
    ...(input.wholeCharacterLimit === undefined
      ? {}
      : { wholeCharacterLimit: input.wholeCharacterLimit - answerLength(texts) }),
    ...(input.answerCharacterLimit === undefined
      ? {}
      : { answerCharacterLimit: input.answerCharacterLimit }),
    ...(input.textCharacterLimit === undefined
      ? {}
      : { textCharacterLimit: input.textCharacterLimit - answerLength(texts) }),
  });
}
