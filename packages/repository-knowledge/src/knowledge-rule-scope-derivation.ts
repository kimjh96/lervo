import { canonicalJson, sha256 } from "./integrity.js";
import { knowledgeGlobMatch } from "./knowledge-delivery-scope.js";
import type { KnowledgeRuleScope } from "./knowledge-rule-profile.js";
import {
  knowledgeRuleScopeCheckInstruction,
  knowledgeRuleScopeInstruction,
  type KnowledgeRuleScopeCheckReason,
  type KnowledgeRuleScopeMap,
  type KnowledgeRuleScopeProposal,
} from "./knowledge-rule-scope-contract.js";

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
    (proposal.reach === "repository") === narrower ||
    (proposal.paths.length > 0 && proposal.actions.length > 0)
  )
    faults.add("response_inconsistent");
  const rule = normalized(input.ruleText);
  const quotes = [...proposal.paths, ...proposal.actions, ...proposal.documents];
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
 * The derivation's decision from its proposal and its independent check. A repository-wide
 * proposal that names no documents changes nothing a rule already has, so it needs no check
 * (`check` is null); every other one is accepted only when the check agrees.
 */
export function decideKnowledgeRuleScope(input: {
  ruleText: string;
  proposal: KnowledgeRuleScopeProposal;
  check: { verdict: "agree" | "disagree"; reasonIds: KnowledgeRuleScopeCheckReason[] } | null;
  trackedPaths: readonly string[];
  documentPaths: readonly string[];
}): KnowledgeRuleScopeDecision {
  const { proposal } = input;
  const faults = knowledgeRuleScopeProposalFaults(input);
  if (faults.length > 0) return { outcome: "unsure", reasonIds: faults };
  const unchanged = proposal.reach === "repository" && proposal.documents.length === 0;
  if (!unchanged && input.check === null)
    return { outcome: "unsure", reasonIds: ["check_unavailable"] };
  // Documents are independent of scope: a check that disputes only them keeps the scope, without
  // the documents.
  const documentsOnly =
    input.check?.verdict === "disagree" &&
    input.check.reasonIds.every((reason) => reason === "document_not_named");
  if (documentsOnly) return derivedScope({ ...proposal, documents: [] });
  if (input.check !== null && input.check.verdict === "disagree")
    return {
      outcome: "unsure",
      reasonIds: [
        "check_disagreed",
        ...input.check.reasonIds.map((reason) => `check_${reason}` as const),
      ],
    };
  return derivedScope(proposal);
}

function derivedScope(proposal: KnowledgeRuleScopeProposal): KnowledgeRuleScopeDecision {
  return {
    outcome: "derived",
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
    ],
  };
}

/** Whether a repository-wide proposal with no documents needs no independent check. */
export function knowledgeRuleScopeProposalUnchanged(proposal: KnowledgeRuleScopeProposal): boolean {
  return (
    proposal.reach === "repository" &&
    proposal.paths.length + proposal.actions.length + proposal.documents.length === 0
  );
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
