// ADR-0719: the owner rules that apply to every action reach every session in full. Lervo builds
// their delivery text once per rule set, and hooks read that set instead of choosing rules under
// a character budget or a deadline. This module holds the provider-neutral parts: which rules
// belong to the set, the text each one is delivered as, and how a set splits into whole-rule parts
// that each fit one provider hook answer.
import { knowledgeRuleWordsJudged } from "./knowledge-rule-enforcement.js";
import {
  knowledgeRuleDeliveredText,
  knowledgeRuleInForce,
  knowledgeRuleUnscoped,
} from "./knowledge-rule-profile.js";
import type { KnowledgeRuleProfile } from "./knowledge-rule-profile.js";
import { knowledgeRuleDeliveredToken, replacedPartsNote } from "./knowledge-rule-replaced-parts.js";

/**
 * One rule in full: its text without the frontmatter, the sentences later rules took the place of,
 * then the documents it names as one compact
 * line, so the agent reads them before relying on the rule (delivery, "What is delivered").
 */
export function knowledgeRuleBlock(rule: KnowledgeRuleProfile, changed = false): string {
  const note = changed ? " (changed since this session last received it)" : "";
  const documents = rule.documents ?? [];
  const named = documents.length === 0 ? "" : `\nDocuments it names: ${documents.join(" · ")}`;
  return `Owner rule ${rule.ruleId}${note}:\n${knowledgeRuleDeliveredText(rule.text)}${replacedPartsNote(rule.replacedParts)}${named}`;
}

/**
 * Whether a rule applies to every action: in force, and either with no path, role, phase, or action
 * scope, or judged in the agent's own words, which no act precedes (ADR-1050).
 * Such a rule is always delivered in full, whatever its weight or dormancy, never as a title line
 * and never left out for space (ADR-0719).
 */
export function knowledgeRuleRepositoryWide(rule: KnowledgeRuleProfile): boolean {
  return (
    knowledgeRuleInForce(rule.state) &&
    (knowledgeRuleUnscoped(rule.scope) || knowledgeRuleWordsJudged(rule.enforcement))
  );
}

/**
 * The version of a kept set. It rises when the rules that belong to a set change, so a hook builds
 * a set an earlier release kept again instead of delivering it without the rules it lacks.
 */
export const REPOSITORY_RULE_SET_SCHEMA_VERSION = 3 as const;

/** One rule of a built set: what it is, by content hash, and the exact text delivered for it. */
export interface RepositoryRuleSetRule {
  ruleId: string;
  /** What a session that received the block holds of the rule: `knowledgeRuleDeliveredToken`. */
  contentHash: string;
  block: string;
  /**
   * Derivation placed the rule in `every_reply` (ADR-0729), so it also ends each prompt and tool
   * answer (ADR-0728). Absent for a rule not placed there.
   */
  everyReply?: true;
  /**
   * The conversation language a placed rule fixes, as its confirmed derivation grounds it; only
   * the conversation language check reads it (ADR-0729).
   */
  fixedLanguage?: string;
}

/** The store coordinates a set was built from, which its version line names. */
export interface RepositoryRuleSetSource {
  authority: "store" | "repository";
  emptyHost: boolean;
  version: number;
  ruleSetDigest: string;
  deliverySetDigest: string;
  /** Rules whose file or item could not be read: named, never guessed at. */
  unreadable: readonly string[];
}

/**
 * The repository-wide rules of one delivery set, in rule ID order, each with its delivered text.
 * The order only makes parts deterministic: every rule is delivered, so none ranks above another.
 */
export interface RepositoryRuleSet extends RepositoryRuleSetSource {
  schemaVersion: typeof REPOSITORY_RULE_SET_SCHEMA_VERSION;
  rules: RepositoryRuleSetRule[];
}

export function buildRepositoryRuleSet(
  source: RepositoryRuleSetSource,
  rules: readonly KnowledgeRuleProfile[],
): RepositoryRuleSet {
  return {
    schemaVersion: REPOSITORY_RULE_SET_SCHEMA_VERSION,
    authority: source.authority,
    emptyHost: source.emptyHost,
    version: source.version,
    ruleSetDigest: source.ruleSetDigest,
    deliverySetDigest: source.deliverySetDigest,
    unreadable: [...source.unreadable].sort(),
    rules: rules
      .filter(knowledgeRuleRepositoryWide)
      .sort((left, right) => (left.ruleId < right.ruleId ? -1 : left.ruleId > right.ruleId ? 1 : 0))
      .map((rule) => ({
        ruleId: rule.ruleId,
        contentHash: knowledgeRuleDeliveredToken(rule),
        block: knowledgeRuleBlock(rule),
        ...(rule.everyReply === true ? { everyReply: true as const } : {}),
        ...(rule.everyReply === true && typeof rule.fixedLanguage === "string"
          ? { fixedLanguage: rule.fixedLanguage }
          : {}),
      })),
  };
}

/** Room a part keeps beside its rules for the version line and the part's own heading. */
export const REPOSITORY_RULE_PART_HEADING_CHARACTERS = 600;
/**
 * How many session-start handlers carry parts of the set and of the rules the session is due again
 * (ADR-0719, ADR-1096). A rule no part had room for holds the next call it covers, which the agent
 * then sends again, so there are more parts than the seven the largest start counted needed. A
 * handler with no part left prints nothing.
 */
export const REPOSITORY_RULE_PART_HANDLERS = 8;

/**
 * The set split into parts of whole rules, each at most `partCharacters` long when its blocks are
 * joined by a blank line. A rule is never cut: one longer than a part fills a part alone.
 */
export function repositoryRuleSetParts<Rule extends Pick<RepositoryRuleSetRule, "block">>(
  rules: readonly Rule[],
  partCharacters: number,
): Rule[][] {
  const parts: Rule[][] = [];
  let current: Rule[] = [];
  let length = 0;
  for (const rule of rules) {
    const added = (current.length === 0 ? 0 : 2) + rule.block.length;
    if (current.length > 0 && length + added > partCharacters) {
      parts.push(current);
      current = [];
      length = 0;
    }
    length += (current.length === 0 ? 0 : 2) + rule.block.length;
    current.push(rule);
  }
  if (current.length > 0) parts.push(current);
  return parts;
}

/**
 * The set split for part handlers: whole-rule parts of at most `partCharacters`, and the rules
 * longer than one part. Those cannot reach the model whole in any hook answer, so they are named
 * by ID with the command that reads them, never sent as a cut-off preview counted as delivered.
 */
export function repositoryRuleSetSplit<Rule extends Pick<RepositoryRuleSetRule, "block">>(
  rules: readonly Rule[],
  partCharacters: number,
): { parts: Rule[][]; tooLong: Rule[] } {
  return {
    parts: repositoryRuleSetParts(
      rules.filter((rule) => rule.block.length <= partCharacters),
      partCharacters,
    ),
    tooLong: rules.filter((rule) => rule.block.length > partCharacters),
  };
}

/** The part size for a provider whose hook answers reach the model whole up to `characterLimit`. */
export function repositoryRulePartCharacters(characterLimit: number): number {
  return characterLimit - REPOSITORY_RULE_PART_HEADING_CHARACTERS;
}

/** The heading of part `index` (1-based) of `count`, after the version line. */
export function repositoryRulePartHeading(index: number, count: number): string {
  return `Owner rules that apply to every action, in full (part ${index} of ${count}):`;
}
