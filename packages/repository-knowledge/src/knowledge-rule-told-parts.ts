// What a session is told of the parts of a rule that no longer hold, and what it is recorded to
// hold of the rule once told. The rule's text never changes for them.
import { canonicalJson, sha256 } from "./integrity.js";
import type { KnowledgeRuleEndedPart } from "./knowledge-rule-ended-parts.js";
import {
  normalizedRuleText,
  replacedSentencesByRule,
  type KnowledgeRuleReplacedPart,
} from "./knowledge-rule-replaced-parts.js";

/** The parts of a rule that no longer hold: a later rule replaced them, or they ended. */
export interface KnowledgeRuleToldParts {
  replacedParts?: readonly KnowledgeRuleReplacedPart[];
  endedParts?: readonly KnowledgeRuleEndedPart[];
}

const PARTS_MARK = "+parts:";

/** What the agent is told of sentences that no longer hold; `rest` closes both, so it is one text. */
const PART_WORDING = {
  // The later rule may be finished, and so not delivered itself; the command shows what it says.
  replaced: (by: string) =>
    `A later owner rule, ${by} (\`lervo knowledge rules show ${by}\`), takes the place of these sentences wherever the two differ`,
  ended: (endsWhen: string) => `What these sentences ask for has ended (${endsWhen})`,
  rest: "everything else in this rule still applies",
} as const;

function partNote(why: string, sentences: readonly string[]): string {
  const quoted = sentences.map((sentence) => `- "${normalizedRuleText(sentence)}"`);
  return `\n${why}; ${PART_WORDING.rest}:\n${quoted.join("\n")}`;
}

/** What delivery adds under the rule's text; empty when all of it still holds. */
export function knowledgeRulePartsNote(rule: KnowledgeRuleToldParts): string {
  return [
    ...replacedSentencesByRule(rule.replacedParts).map((part) =>
      partNote(PART_WORDING.replaced(part.by), part.sentences),
    ),
    ...(rule.endedParts ?? []).map((part) =>
      partNote(PART_WORDING.ended(normalizedRuleText(part.endsWhen)), part.sentences),
    ),
  ].join("");
}

/**
 * What a session is recorded to hold of a rule: its content hash, and a digest of the parts told
 * with it. The text does not change when a part is replaced or ends, so the hash alone would leave
 * a session that holds the older rule untold.
 */
export function knowledgeRuleDeliveredToken(
  rule: { contentHash: string } & KnowledgeRuleToldParts,
): string {
  const replaced = replacedSentencesByRule(rule.replacedParts);
  const ended = (rule.endedParts ?? []).map(({ sentences, endsWhen }) => ({ sentences, endsWhen }));
  if (replaced.length === 0 && ended.length === 0) return rule.contentHash;
  // Replaced parts alone keep the digest they had before a part could end, so no session is told
  // again of a rule that did not change.
  const told = ended.length === 0 ? replaced : { replaced, ended };
  return `${rule.contentHash}${PARTS_MARK}${sha256(canonicalJson(told)).slice(7, 23)}`;
}

/** The content hash in a delivered token, for reading the text the session received. */
export function deliveredTokenContentHash(token: string): string {
  const at = token.indexOf(PARTS_MARK);
  return at === -1 ? token : token.slice(0, at);
}
