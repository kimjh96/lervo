// One rule's scope derivation (rule lifecycle, "Deriving scope"): the proposal, the independent
// check, and the decision. The caller supplies the provider call, so the resident's governed call
// and the replay's direct one run the same derivation.
import {
  canonicalJson,
  decideKnowledgeRuleScope,
  knowledgeRuleDeliveredText,
  knowledgeRuleScopeCheckInstruction,
  knowledgeRuleScopeCheckRequest,
  knowledgeRuleScopeInputsDigest,
  knowledgeRuleScopeInstruction,
  knowledgeRuleScopeProposalFaults,
  knowledgeRuleScopeProposalUnchanged,
  knowledgeRuleScopeRequest,
  parseKnowledgeRuleScopeCheckResponse,
  parseKnowledgeRuleScopeResponse,
  sha256,
  type KnowledgeRuleProfile,
  type KnowledgeRuleScopeDecision,
  type KnowledgeRuleScopeProposal,
} from "@lervo/repository-knowledge";
import type { ProviderJsonRequest } from "@lervo/schemas";

import type { KnowledgeRuleScopeRepository } from "./knowledge-rule-scope-map.js";

/** A provider call's answer, or why there is none: `deferred` waits, `failed` ran and broke. */
export type KnowledgeRuleScopeAnswer =
  { status: "answered"; value: unknown } | { status: "deferred" | "failed" };

/** Runs one no-capability call in a fresh session, so the check never sees the proposal's. */
export type KnowledgeRuleScopeAsk = (call: {
  stage: "derive" | "check";
  systemPrompt: string;
  request: ProviderJsonRequest;
}) => Promise<KnowledgeRuleScopeAnswer>;

export interface KnowledgeRuleScopeOutcome {
  decision: KnowledgeRuleScopeDecision;
  /** sha256 digests of the responses the decision rests on. */
  evidenceRefs: string[];
  /** What the derivation read (`knowledgeRuleScopeInputsDigest`). */
  inputsDigest: string;
}

/**
 * Derives one rule's scope, or null when a call was deferred, or the proposal call failed, so the
 * rule waits for a later attempt. A check that fails or answers out of contract makes the
 * decision `unsure`: a scope is never accepted without its check.
 */
export async function deriveKnowledgeRuleScope(input: {
  rule: KnowledgeRuleProfile;
  repository: KnowledgeRuleScopeRepository;
  ask: KnowledgeRuleScopeAsk;
}): Promise<KnowledgeRuleScopeOutcome | null> {
  const { rule, repository } = input;
  const subject = {
    ruleId: rule.ruleId,
    title: rule.title,
    text: knowledgeRuleDeliveredText(rule.text),
  };
  const proposed = await input.ask({
    stage: "derive",
    systemPrompt: knowledgeRuleScopeInstruction,
    request: knowledgeRuleScopeRequest({ rule: subject, map: repository.map }),
  });
  if (proposed.status !== "answered") return null;
  const evidenceRefs = [sha256(canonicalJson(proposed.value))];
  const inputsDigest = knowledgeRuleScopeInputsDigest({
    ruleContentHash: rule.contentHash,
    map: repository.map,
  });
  let proposal: KnowledgeRuleScopeProposal;
  try {
    proposal = parseKnowledgeRuleScopeResponse(proposed.value);
  } catch {
    return {
      decision: { outcome: "unsure", reasonIds: ["response_invalid"] },
      evidenceRefs,
      inputsDigest,
    };
  }
  const facts = {
    ruleText: subject.text,
    proposal,
    trackedPaths: repository.trackedPaths,
    documentPaths: repository.map.documents.map((document) => document.path),
  };
  const unchecked = () => ({
    decision: decideKnowledgeRuleScope({ ...facts, check: null }),
    evidenceRefs,
    inputsDigest,
  });
  // A proposal its own content rules out, or one that changes nothing, needs no second call.
  if (
    knowledgeRuleScopeProposalUnchanged(proposal) ||
    knowledgeRuleScopeProposalFaults(facts).length > 0
  )
    return unchecked();
  const checked = await input.ask({
    stage: "check",
    systemPrompt: knowledgeRuleScopeCheckInstruction,
    request: knowledgeRuleScopeCheckRequest({ rule: subject, map: repository.map, proposal }),
  });
  if (checked.status === "deferred") return null;
  if (checked.status !== "answered") return unchecked();
  evidenceRefs.push(sha256(canonicalJson(checked.value)));
  let check;
  try {
    check = parseKnowledgeRuleScopeCheckResponse(checked.value);
  } catch {
    return unchecked();
  }
  return { decision: decideKnowledgeRuleScope({ ...facts, check }), evidenceRefs, inputsDigest };
}
