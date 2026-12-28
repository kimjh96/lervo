import { Document, isMap, parse, parseDocument } from "yaml";

import type { KnowledgeRuleEnforcement } from "./knowledge-rule-enforcement.js";
import type { KnowledgeRuleEndedPart } from "./knowledge-rule-ended-parts.js";
import type { KnowledgeRuleReplacedPart } from "./knowledge-rule-replaced-parts.js";
import { knowledgeRuleTitle } from "./knowledge-store-items.js";

/**
 * What delivery needs to know about an owner rule (rule lifecycle, "Weight and scope" and
 * "States"): its weight, its scope, and its state, read from the rule's own frontmatter under
 * `lervo.durableInstruction`, with the top-level `paths` list that applied instruction preparation
 * already reads. A rule that names none of them is an `active`, `normal` rule with no narrower
 * scope, which is how every rule written before ADR-0687 reads.
 */
export type KnowledgeRuleWeight = "required" | "normal" | "reference";
export type KnowledgeRuleState = "active" | "dormant" | "superseded" | "retired";
/**
 * The actions a rule's scope can name (rule lifecycle, "Weight and scope"): `edit`, any write, and
 * the consequential actions delivery brings rules before, the last four from ADR-0729.
 */
export const KNOWLEDGE_RULE_ACTIONS = [
  "edit",
  "commit",
  "push",
  "merge",
  "claim",
  "pull_request",
  "review",
  "release",
  "assign",
] as const;
export type KnowledgeRuleAction = (typeof KNOWLEDGE_RULE_ACTIONS)[number];
export type KnowledgeRulePhase = "design" | "implementation" | "review";
export type KnowledgeRuleDormancy = "scope_unmatched" | "imported" | "unused";
/** Why a rule was retired: the owner said so, or what it applied to or asked for is over. */
export type KnowledgeRuleRetirement = "owner_said" | "scope_gone" | "ended";

export interface KnowledgeRuleScope {
  /** Repository-relative globs: `*` within a segment, `**` across segments. */
  paths: string[];
  roles: string[];
  phases: KnowledgeRulePhase[];
  actions: KnowledgeRuleAction[];
}

export interface KnowledgeRuleProfile {
  ruleId: string;
  title: string;
  /** The rule's full Markdown, as delivered. */
  text: string;
  contentHash: string;
  weight: KnowledgeRuleWeight;
  /** Whether the rule's own text names its weight, rather than reading as `normal` by default. */
  weightStated?: boolean;
  scope: KnowledgeRuleScope;
  /** Whether the rule's own text names a scope, which a derived scope never replaces. */
  scopeStated?: boolean;
  /**
   * Repository documents the rule names, as its lifecycle profile records them (rule lifecycle,
   * "Deriving scope"); delivery lists them after the rule's text. A rule's text names none.
   */
  documents?: string[];
  /**
   * Whether derivation and its check placed the rule in `every_reply` (ADR-0729), so it ends each
   * prompt and tool answer (ADR-0728). A rule's text never places it there.
   */
  everyReply?: boolean;
  /**
   * The conversation language an `every_reply` rule fixes, as its confirmed derivation grounds it.
   * Only the conversation language check reads it; readers take the language from the policy.
   */
  fixedLanguage?: string | null;
  /**
   * Where the rule is enforced, as its lifecycle profile records it for its current text
   * (ADR-0743); null when none was decided, absent while the repository holds its rules.
   */
  enforcement?: KnowledgeRuleEnforcement | null;
  state: KnowledgeRuleState;
  dormantBecause: KnowledgeRuleDormancy | null;
  /** Why the rule is retired; absent while the repository holds its rules. */
  retiredBecause?: KnowledgeRuleRetirement | null;
  /** The sentences later rules took the place of; delivery names them under the text. */
  replacedParts?: KnowledgeRuleReplacedPart[];
  /** The sentences whose request has ended; delivery names them under the text. */
  endedParts?: KnowledgeRuleEndedPart[];
}

const WEIGHTS: readonly KnowledgeRuleWeight[] = ["required", "normal", "reference"];
const STATES: readonly KnowledgeRuleState[] = ["active", "dormant", "superseded", "retired"];
const PHASES: readonly KnowledgeRulePhase[] = ["design", "implementation", "review"];
const DORMANCY: readonly KnowledgeRuleDormancy[] = ["scope_unmatched", "imported", "unused"];

/**
 * Whether a rule in this state is in force (rule lifecycle, "States"): a superseded or retired
 * rule is never delivered, while a dormant one is still offered by its title line.
 */
export function knowledgeRuleInForce(state: KnowledgeRuleState): boolean {
  return state !== "superseded" && state !== "retired";
}
// The bounds applied instruction preparation sets for its `paths` list.
const MAXIMUM_SCOPE_ENTRIES = 64;
const MAXIMUM_SCOPE_ENTRY_CHARACTERS = 1024;

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** The rule's frontmatter, or nothing for a rule without readable frontmatter. */
function frontmatter(content: string): Record<string, unknown> {
  const lines = content.split("\n");
  if (lines[0] !== "---") return {};
  const end = lines.indexOf("---", 1);
  if (end < 0) return {};
  try {
    return record(parse(lines.slice(1, end).join("\n"), { maxAliasCount: 0 })) ?? {};
  } catch {
    return {};
  }
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

/** Each listed string the field allows, once, bounded; anything else is left out, never guessed. */
function list<T extends string>(value: unknown, allowed?: readonly T[]): T[] {
  const entries = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  const kept = entries.filter(
    (entry): entry is T =>
      typeof entry === "string" &&
      entry.trim() !== "" &&
      entry.length <= MAXIMUM_SCOPE_ENTRY_CHARACTERS &&
      (allowed === undefined || (allowed as readonly string[]).includes(entry)),
  );
  return [...new Set(kept.map((entry) => entry.trim() as T))].slice(0, MAXIMUM_SCOPE_ENTRIES);
}

/** A repository-relative glob: no absolute path, no parent step, forward slashes only. */
function relativeGlob(path: string): boolean {
  return !path.startsWith("/") && !path.includes("\\") && !path.split("/").includes("..");
}

/**
 * The delivery profile of one owner rule, or null when it has no title, since a rule delivery
 * cannot name stays readable only through `lervo knowledge rules show`.
 */
export function knowledgeRuleProfile(
  ruleId: string,
  text: string,
  contentHash: string,
): KnowledgeRuleProfile | null {
  const title = knowledgeRuleTitle(text);
  if (title === null) return null;
  const metadata = frontmatter(text);
  const fields = record(record(metadata.lervo)?.durableInstruction) ?? {};
  const scope = record(fields.scope) ?? {};
  const state = oneOf(fields.state, STATES, "active");
  const ruleScope: KnowledgeRuleScope = {
    // The top-level `paths` list is the scope applied instruction preparation already reads.
    paths: [...new Set([...list<string>(metadata.paths), ...list<string>(scope.paths)])]
      .filter(relativeGlob)
      .slice(0, MAXIMUM_SCOPE_ENTRIES),
    roles: list<string>(scope.roles),
    phases: list(scope.phases, PHASES),
    actions: list(scope.actions, KNOWLEDGE_RULE_ACTIONS),
  };
  return {
    ruleId,
    title,
    text,
    contentHash,
    weight: oneOf(fields.weight, WEIGHTS, "normal"),
    weightStated: WEIGHTS.includes(fields.weight as KnowledgeRuleWeight),
    scope: ruleScope,
    scopeStated: !knowledgeRuleUnscoped(ruleScope),
    state,
    dormantBecause:
      state === "dormant" ? oneOf(fields.dormantBecause, DORMANCY, "scope_unmatched") : null,
  };
}

/**
 * The rule as delivery shows it: its Markdown without the frontmatter, whose fields are Lervo's
 * metadata and cost a third of a delivery's characters (knowledge delivery, "What is delivered").
 */
export function knowledgeRuleDeliveredText(text: string): string {
  const lines = text.split("\n");
  const end = lines[0] === "---" ? lines.indexOf("---", 1) : -1;
  return (end < 0 ? text : lines.slice(end + 1).join("\n")).trim();
}

/** Whether a rule has no narrower scope, so it applies to every action. */
export function knowledgeRuleUnscoped(scope: KnowledgeRuleScope): boolean {
  return (
    scope.paths.length === 0 &&
    scope.roles.length === 0 &&
    scope.phases.length === 0 &&
    scope.actions.length === 0
  );
}

/** The lifecycle fields delivery reads from a rule's frontmatter. */
export type KnowledgeRuleFrontmatterLifecycle = Pick<
  KnowledgeRuleProfile,
  "state" | "weight" | "dormantBecause"
>;

/**
 * The rule's text with `lifecycle` written into its `lervo.durableInstruction` frontmatter, so a
 * repository that holds its rules again delivers the rule as the store did (migration.md
 * "Rollback"). The text is returned unchanged when it already reads that way, and only the fields
 * that differ are set. Null when the frontmatter cannot be read or would not read back as
 * `lifecycle`, since writing it then would guess.
 */
export function knowledgeRuleTextWithLifecycle(
  ruleId: string,
  text: string,
  lifecycle: KnowledgeRuleFrontmatterLifecycle,
): string | null {
  const reads = (candidate: string) => {
    const profile = knowledgeRuleProfile(ruleId, candidate, "");
    return profile === null
      ? null
      : profile.state === lifecycle.state &&
          profile.weight === lifecycle.weight &&
          profile.dormantBecause === lifecycle.dormantBecause;
  };
  const current = reads(text);
  if (current !== false) return current === true ? text : null;
  const lines = text.split("\n");
  const end = lines[0] === "---" ? lines.indexOf("---", 1) : 0;
  if (end < 0) return null;
  const parsed = parseDocument(end === 0 ? "" : lines.slice(1, end).join("\n"));
  if (parsed.errors.length > 0) return null;
  const head = parsed.contents === null ? new Document({}) : parsed;
  if (!isMap(head.contents)) return null;
  const path = ["lervo", "durableInstruction"];
  const before = knowledgeRuleProfile(ruleId, text, "")!;
  try {
    if (before.state !== lifecycle.state) head.setIn([...path, "state"], lifecycle.state);
    if (before.weight !== lifecycle.weight) head.setIn([...path, "weight"], lifecycle.weight);
    if (lifecycle.dormantBecause !== null && before.dormantBecause !== lifecycle.dormantBecause)
      head.setIn([...path, "dormantBecause"], lifecycle.dormantBecause);
  } catch {
    // A scalar where the path needs a map, such as `lervo: true`.
    return null;
  }
  const body = end === 0 ? lines : lines.slice(end + 1);
  // No folding: a long value the owner wrote on one line stays on one line.
  const written = ["---", head.toString({ lineWidth: 0 }).trimEnd(), "---", ...body].join("\n");
  return reads(written) === true ? written : null;
}
