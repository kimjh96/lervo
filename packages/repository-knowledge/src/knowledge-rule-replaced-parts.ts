// The sentences of a rule that a later owner rule took the place of (rule lifecycle, "The later
// statement"). A statement that contradicts or repeats only part of an older rule leaves the rest
// in force: the older rule keeps its text and its state, and its profile names the replaced
// sentences and the rule that replaced them. Delivery says so under the rule's text, for as long
// as the later rule is in force.
import { canonicalJson, sha256 } from "./integrity.js";
import type { KnowledgeRuleState } from "./knowledge-rule-profile.js";

/** What one later rule took the place of in this rule. */
export interface KnowledgeRuleReplacedPart {
  /** The later owner rule. */
  by: string;
  /** The replaced or excepted sentences, each quoted from this rule's text. */
  sentences: string[];
  /** The conflict check that judged the pair. */
  checkRef: string;
}

/** The sentences one check names from one rule, and the length of each. */
export const MAXIMUM_CHECKED_SENTENCES = 8;
export const MAXIMUM_CHECKED_SENTENCE_CHARACTERS = 600;

const RULE_ID = /^rule_[a-f0-9]{24}$/u;
const CHECK_REF = /^(?:sha256:[a-f0-9]{64}|evt_[A-Za-z0-9_-]{1,128})$/u;
const PARTS_MARK = "+parts:";

/** A text as quotes are compared: runs of white space are one space. */
export function normalizedRuleText(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

export function validReplacedSentences(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= MAXIMUM_CHECKED_SENTENCES &&
    value.every(
      (sentence) =>
        typeof sentence === "string" &&
        sentence.trim() !== "" &&
        sentence.length <= MAXIMUM_CHECKED_SENTENCE_CHARACTERS,
    )
  );
}

export function validReplacedPartCheckRef(value: unknown): value is string {
  return typeof value === "string" && CHECK_REF.test(value);
}

/** Whether `value` is a non-empty list of replaced parts, one per later rule, none of them itself. */
export function validKnowledgeRuleReplacedParts(value: unknown, ownRuleId: string): boolean {
  if (!Array.isArray(value) || value.length === 0) return false;
  const by = new Set<string>();
  for (const entry of value as unknown[]) {
    if (entry === null || typeof entry !== "object") return false;
    const part = entry as Partial<KnowledgeRuleReplacedPart>;
    if (
      Object.keys(entry).length !== 3 ||
      typeof part.by !== "string" ||
      !RULE_ID.test(part.by) ||
      part.by === ownRuleId ||
      by.has(part.by) ||
      !validReplacedSentences(part.sentences) ||
      !validReplacedPartCheckRef(part.checkRef)
    )
      return false;
    by.add(part.by);
  }
  return true;
}

/** `parts` with `part` in place of what the same later rule replaced before, in rule ID order. */
export function withReplacedPart(
  parts: readonly KnowledgeRuleReplacedPart[] | undefined,
  part: KnowledgeRuleReplacedPart,
): KnowledgeRuleReplacedPart[] {
  return [...(parts ?? []).filter((entry) => entry.by !== part.by), part].sort((left, right) =>
    left.by < right.by ? -1 : 1,
  );
}

/**
 * The parts that still hold: the later rule is in force, and the sentence is still in the text. A
 * later rule that ended gives its sentences back, so nothing the owner said is lost with it. One
 * whose state is `unknown`, its file unreadable now, still holds: that it ended would be a guess.
 */
export function currentReplacedParts(
  parts: readonly KnowledgeRuleReplacedPart[] | undefined,
  text: string,
  stateOf: (ruleId: string) => KnowledgeRuleState | "absent" | "unknown",
): KnowledgeRuleReplacedPart[] {
  const normalized = normalizedRuleText(text);
  return (parts ?? []).flatMap((part) => {
    const state = stateOf(part.by);
    if (state === "absent" || state === "superseded" || state === "retired") return [];
    const sentences = part.sentences.filter((sentence) =>
      normalized.includes(normalizedRuleText(sentence)),
    );
    return sentences.length === 0 ? [] : [{ ...part, sentences }];
  });
}

/**
 * `rules` with only the replaced parts that hold now, judged against the whole set. A rule whose
 * parts are unchanged is the same object, and none is changed in place, since a reader keeps them.
 */
export function withCurrentReplacedParts<
  Rule extends {
    ruleId: string;
    text: string;
    state: KnowledgeRuleState;
    replacedParts?: KnowledgeRuleReplacedPart[];
  },
>(rules: readonly Rule[], unreadable: readonly string[]): Rule[] {
  if (rules.every((rule) => rule.replacedParts === undefined)) return [...rules];
  const states = new Map(rules.map((rule) => [rule.ruleId, rule.state]));
  const stateOf = (ruleId: string) =>
    states.get(ruleId) ?? (unreadable.includes(ruleId) ? "unknown" : "absent");
  return rules.map((rule) => {
    if (rule.replacedParts === undefined) return rule;
    const { replacedParts, ...rest } = rule;
    const current = currentReplacedParts(replacedParts, rule.text, stateOf);
    return (current.length === 0 ? rest : { ...rest, replacedParts: current }) as Rule;
  });
}

/** What delivery adds under the rule's text; empty when nothing of it was replaced. */
export function replacedPartsNote(parts: readonly KnowledgeRuleReplacedPart[] | undefined): string {
  return (parts ?? [])
    .map(
      (part) =>
        `\nA later owner rule, ${part.by}, takes the place of these sentences wherever the two differ; everything else in this rule still applies:\n${part.sentences
          .map((sentence) => `- "${normalizedRuleText(sentence)}"`)
          .join("\n")}`,
    )
    .join("");
}

/**
 * What a session is recorded to hold of a rule: its content hash, and a digest of the replaced
 * parts told with it. The text does not change when a later rule replaces a part, so the hash alone
 * would leave a session that holds the older rule untold.
 */
export function knowledgeRuleDeliveredToken(rule: {
  contentHash: string;
  replacedParts?: readonly KnowledgeRuleReplacedPart[];
}): string {
  const parts = rule.replacedParts ?? [];
  if (parts.length === 0) return rule.contentHash;
  const told = parts.map(({ by, sentences }) => ({ by, sentences }));
  return `${rule.contentHash}${PARTS_MARK}${sha256(canonicalJson(told)).slice(7, 23)}`;
}

/** The content hash in a delivered token, for reading the text the session received. */
export function deliveredTokenContentHash(token: string): string {
  const at = token.indexOf(PARTS_MARK);
  return at === -1 ? token : token.slice(0, at);
}
