import { canonicalJson, sha256 } from "./integrity.js";
import { knowledgeGlobMatch } from "./knowledge-delivery-scope.js";
import type { KnowledgeRuleScope } from "./knowledge-rule-profile.js";
import {
  knowledgeRuleScopeCheckInstruction,
  knowledgeRuleScopeInstruction,
  type KnowledgeRuleLanguage,
  type KnowledgeRuleScopeCheck,
  type KnowledgeRuleScopeCheckReason,
  type KnowledgeRuleScopeMap,
  type KnowledgeRuleScopeProposal,
} from "./knowledge-rule-scope-contract.js";
import type { KnowledgeRuleScopeReach } from "./knowledge-rule-scope-record.js";

// Rule lifecycle, "Deriving scope": the decision on a proposal and its check, made in code, and
// the digest of the inputs a judgment rests on. The provider contract is
// `knowledge-rule-scope-contract.ts`.

/** Why a derivation is unsure; the rule then keeps the scope its text names. */
export type KnowledgeRuleScopeUnsureReason =
  | "low_confidence"
  | "response_inconsistent"
  | "quote_not_in_rule"
  | "path_unsafe"
  | "path_matches_nothing"
  | "path_covers_everything"
  | "document_missing"
  | "check_disagreed"
  | "check_unavailable"
  | "response_invalid"
  | "scope_paths_gone"
  | `check_${KnowledgeRuleScopeCheckReason}`;

export type KnowledgeRuleScopeDecision =
  | {
      outcome: "derived";
      /** `every_reply` keeps no narrower scope and rides at the end of each answer (ADR-0728). */
      reach: KnowledgeRuleScopeReach;
      /** The conversation language an `every_reply` rule fixes, confirmed by the check. */
      language: KnowledgeRuleLanguage | null;
      scope: KnowledgeRuleScope;
      documents: string[];
      grounds: { target: string; quote: string }[];
    }
  | { outcome: "unsure"; reasonIds: KnowledgeRuleScopeUnsureReason[] };

/** Whitespace-insensitive, so a quote that wraps differently still reads as the rule's own words. */
const normalized = (value: string) => value.replace(/\s+/gu, " ").trim();

function safeGlob(glob: string): boolean {
  return (
    !glob.startsWith("/") &&
    !glob.includes("\\") &&
    !glob.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
  );
}

/**
 * What the proposal's own content allows, before any check: whether every quote is the rule's own
 * words, every path names files the repository tracks without naming all of them, and every
 * document is one the map offered. Empty when nothing stands against it.
 */
export function knowledgeRuleScopeProposalFaults(input: {
  ruleText: string;
  proposal: KnowledgeRuleScopeProposal;
  trackedPaths: readonly string[];
  /** The documents the map offered; a named document must be one of them. */
  documentPaths: readonly string[];
}): KnowledgeRuleScopeUnsureReason[] {
  const { proposal } = input;
  const faults = new Set<KnowledgeRuleScopeUnsureReason>();
  if (proposal.confidence !== "high") faults.add("low_confidence");
  const narrower = proposal.paths.length + proposal.actions.length > 0;
  if (
    (proposal.reach === "every_reply") === narrower ||
    (proposal.paths.length > 0 && proposal.actions.length > 0) ||
    (proposal.reach === "narrower" && proposal.language !== null)
  )
    faults.add("response_inconsistent");
  const rule = normalized(input.ruleText);
  const quotes = [
    ...proposal.paths,
    ...proposal.actions,
    ...proposal.documents,
    ...(proposal.language === null ? [] : [proposal.language]),
  ];
  if (quotes.some((entry) => !rule.includes(normalized(entry.quote))))
    faults.add("quote_not_in_rule");
  for (const { glob } of proposal.paths) {
    if (!safeGlob(glob)) {
      faults.add("path_unsafe");
      continue;
    }
    const matched = input.trackedPaths.filter((path) => knowledgeGlobMatch(glob, path) !== null);
    if (matched.length === 0) faults.add("path_matches_nothing");
    else if (matched.length === input.trackedPaths.length) faults.add("path_covers_everything");
  }
  const offered = new Set(input.documentPaths);
  if (proposal.documents.some((document) => !offered.has(document.path)))
    faults.add("document_missing");
  return [...faults].sort();
}

/**
 * The derivation's decision from its proposal and its independent check (ADR-0729). Every
 * proposal needs the check's agreement: `every_reply` decides which rules end each prompt and
 * tool answer, and a narrower one where a rule arrives. A check that disputes only the documents
 * or the language keeps the reach and scope, without what it disputed: a disputed language is
 * left unjudged. One that names the paths a scope misses completes it (ADR-0891): the named paths
 * pass the proposal's own tests, and they only widen the scope, so the rule reaches no less work.
 */
export function decideKnowledgeRuleScope(input: {
  ruleText: string;
  proposal: KnowledgeRuleScopeProposal;
  check: KnowledgeRuleScopeCheck | null;
  trackedPaths: readonly string[];
  documentPaths: readonly string[];
}): KnowledgeRuleScopeDecision {
  const { proposal, check } = input;
  const faults = knowledgeRuleScopeProposalFaults(input);
  if (faults.length > 0) return { outcome: "unsure", reasonIds: faults };
  if (check === null) return { outcome: "unsure", reasonIds: ["check_unavailable"] };
  if (check.verdict === "agree") return derivedScope(proposal);
  const settled = settledProposal(proposal, check);
  if (
    settled !== null &&
    knowledgeRuleScopeProposalFaults({ ...input, proposal: settled }).length === 0
  )
    return derivedScope(settled);
  return {
    outcome: "unsure",
    reasonIds: ["check_disagreed", ...check.reasonIds.map((reason) => `check_${reason}` as const)],
  };
}

/** The proposal with what a disagreeing check disputed settled, or null when that is not possible. */
function settledProposal(
  proposal: KnowledgeRuleScopeProposal,
  check: KnowledgeRuleScopeCheck,
): KnowledgeRuleScopeProposal | null {
  const settled = { ...proposal };
  for (const reason of check.reasonIds) {
    if (reason === "document_not_named") settled.documents = [];
    else if (reason === "language_wrong") settled.language = null;
    else if (
      reason === "misses_governed_work" &&
      proposal.paths.length > 0 &&
      check.missedPaths.length > 0
    )
      settled.paths = [...proposal.paths, ...check.missedPaths];
    else return null;
  }
  return settled;
}

function derivedScope(proposal: KnowledgeRuleScopeProposal): KnowledgeRuleScopeDecision {
  return {
    outcome: "derived",
    reach: proposal.reach,
    language: proposal.language,
    scope: {
      paths: [...new Set(proposal.paths.map((entry) => entry.glob))].sort(),
      roles: [],
      phases: [],
      actions: [...new Set(proposal.actions.map((entry) => entry.action))].sort(),
    },
    documents: [...new Set(proposal.documents.map((entry) => entry.path))].sort(),
    grounds: [
      ...proposal.paths.map((entry) => ({ target: entry.glob, quote: entry.quote })),
      ...proposal.actions.map((entry) => ({ target: entry.action, quote: entry.quote })),
      ...proposal.documents.map((entry) => ({ target: entry.path, quote: entry.quote })),
      ...(proposal.language === null
        ? []
        : [{ target: `language:${proposal.language.tag}`, quote: proposal.language.quote }]),
    ],
  };
}

/**
 * The digest of the instructions a proposal and its check are made under. A proposal waiting for
 * its check stays usable while they and the rule's text are the same (ADR-1010).
 */
export function knowledgeRuleScopeInstructionsDigest(): string {
  return sha256(canonicalJson([knowledgeRuleScopeInstruction, knowledgeRuleScopeCheckInstruction]));
}

/**
 * The digest of everything a derivation reads: the rule's text, both instructions, and the
 * repository map. An unsure judgment is derived again only once it changes.
 */
export function knowledgeRuleScopeInputsDigest(input: {
  ruleContentHash: string;
  map: KnowledgeRuleScopeMap;
}): string {
  return sha256(
    canonicalJson({
      rule: input.ruleContentHash,
      instructions: [knowledgeRuleScopeInstruction, knowledgeRuleScopeCheckInstruction],
      map: input.map,
    }),
  );
}
