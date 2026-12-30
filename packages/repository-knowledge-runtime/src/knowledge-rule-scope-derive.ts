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
  knowledgeRuleScopeProbeHits,
  knowledgeRuleScopeProposalFaults,
  knowledgeRuleScopeRequest,
  parseKnowledgeRuleScopeCheckResponse,
  parseKnowledgeRuleScopeResponse,
  sha256,
  type KnowledgeRuleProfile,
  type KnowledgeRuleScopeAnsweredBy,
  type KnowledgeRuleScopeAnswerSource,
  type KnowledgeRuleScopeDecision,
  type KnowledgeRuleScopeProbeHit,
  type KnowledgeRuleScopeProposal,
} from "@lervo/repository-knowledge";
import type { ProviderJsonRequest } from "@lervo/schemas";

import type { KnowledgeRuleScopeRepository } from "./knowledge-rule-scope-map.js";

/** A provider call's answer, or why there is none: `deferred` waits, `failed` ran and broke. */
export type KnowledgeRuleScopeAnswer =
  /** `source`: who answered; a caller that could not observe it leaves it out. */
  | { status: "answered"; value: unknown; source?: KnowledgeRuleScopeAnswerSource }
  | { status: "failed" }
  /**
   * `attempted`: the call ran before it was deferred, as when the provider became unavailable.
   * `cut`: it ran, and the resident's stop ended it, which says nothing about the rule.
   */
  | { status: "deferred"; attempted?: true; cut?: true };

/** Runs one no-capability call in a fresh session, so the check never sees the proposal's. */
export type KnowledgeRuleScopeAsk = (call: {
  stage: KnowledgeRuleScopeAnsweredBy["stage"];
  systemPrompt: string;
  request: ProviderJsonRequest;
  /** The resident's call places a new owner rule text outside the foreground share (ADR-0733). */
  placement?: boolean;
}) => Promise<KnowledgeRuleScopeAnswer>;

/** A proposal kept until its check runs, with who made it when that was observed. */
export interface KnowledgeRuleScopeHeldAnswer {
  value: unknown;
  source?: KnowledgeRuleScopeAnswerSource;
}

/** An answer whose call did not say who gave it is recorded as unknown, never guessed. */
const answered = (
  stage: KnowledgeRuleScopeAnsweredBy["stage"],
  source: KnowledgeRuleScopeAnswerSource | undefined,
): KnowledgeRuleScopeAnsweredBy => ({
  stage,
  ...(source ?? { provider: null, models: [], cliVersion: null }),
});

export interface KnowledgeRuleScopeOutcome {
  decision: KnowledgeRuleScopeDecision;
  /** sha256 digests of the responses the decision rests on. */
  evidenceRefs: string[];
  /** Who gave each of those responses, in the same order. */
  answeredBy: KnowledgeRuleScopeAnsweredBy[];
  /** What the derivation read (`knowledgeRuleScopeInputsDigest`). */
  inputsDigest: string;
  /** The proposal has paths but named no text to search for, so what they leave out is unknown. */
  leftOutUnsearched?: true;
}

/**
 * Where one rule's derivation stands. `awaiting_check`: the proposal is in, but its check could
 * not run yet; the caller keeps the proposal and passes it back, so the check runs on a later
 * call without proposing again. The resident gives a cycle's owner-turn work one provider call, so a
 * rule that needs a check takes two cycles. `searchFailure`: the search its check needs failed, so
 * the caller keeps the proposal and reports the failure. `waiting`: the proposal call was deferred or failed.
 */
export type KnowledgeRuleScopeStep =
  | { status: "decided"; outcome: KnowledgeRuleScopeOutcome }
  | {
      status: "awaiting_check";
      proposal: KnowledgeRuleScopeHeldAnswer;
      searchFailure?: Error;
    }
  | { status: "waiting" };

/**
 * What the check sees of the areas a scope of paths leaves out; a scope without paths leaves none.
 * Null when the proposal named no text to search for: nothing was searched, so nothing is known.
 */
async function occurrencesOutsideScope(
  repository: KnowledgeRuleScopeRepository,
  proposal: KnowledgeRuleScopeProposal,
): Promise<KnowledgeRuleScopeProbeHit[] | null> {
  if (proposal.paths.length === 0) return [];
  if (proposal.probes.length === 0) return null;
  return knowledgeRuleScopeProbeHits({
    matches: await repository.findTexts(proposal.probes),
    globs: proposal.paths.map((path) => path.glob),
    areaPaths: repository.map.areas.map((area) => area.path),
  });
}

/**
 * Derives one rule's scope, from a proposal held from an earlier call when there is one. A check
 * that fails or answers out of contract makes the decision `unsure`: a scope is never accepted
 * without its check.
 */
export async function deriveKnowledgeRuleScope(input: {
  rule: KnowledgeRuleProfile;
  repository: KnowledgeRuleScopeRepository;
  ask: KnowledgeRuleScopeAsk;
  /** The proposal response of an earlier call whose check could not run, for the same text. */
  heldProposal?: KnowledgeRuleScopeHeldAnswer;
}): Promise<KnowledgeRuleScopeStep> {
  const { rule, repository } = input;
  const subject = {
    ruleId: rule.ruleId,
    title: rule.title,
    text: knowledgeRuleDeliveredText(rule.text),
  };
  const proposed =
    input.heldProposal === undefined
      ? await input.ask({
          stage: "derive",
          systemPrompt: knowledgeRuleScopeInstruction,
          request: knowledgeRuleScopeRequest({ rule: subject, map: repository.map }),
        })
      : { status: "answered" as const, ...input.heldProposal };
  if (proposed.status !== "answered") return { status: "waiting" };
  const evidenceRefs = [sha256(canonicalJson(proposed.value))];
  const answeredBy = [answered("derive", proposed.source)];
  const inputsDigest = knowledgeRuleScopeInputsDigest({
    ruleContentHash: rule.contentHash,
    map: repository.map,
  });
  let proposal: KnowledgeRuleScopeProposal;
  try {
    proposal = parseKnowledgeRuleScopeResponse(proposed.value);
  } catch {
    const outcome: KnowledgeRuleScopeOutcome = {
      decision: { outcome: "unsure", reasonIds: ["response_invalid"] },
      evidenceRefs,
      answeredBy,
      inputsDigest,
    };
    return { status: "decided", outcome };
  }
  const facts = {
    ruleText: subject.text,
    proposal,
    trackedPaths: repository.trackedPaths,
    documentPaths: repository.map.documents.map((document) => document.path),
  };
  const unchecked = (): KnowledgeRuleScopeStep => ({
    status: "decided",
    outcome: {
      decision: decideKnowledgeRuleScope({ ...facts, check: null }),
      evidenceRefs,
      answeredBy,
      inputsDigest,
    },
  });
  // A proposal its own content rules out needs no second call. Every other one, `every_reply`
  // included, is accepted only when the check agrees (ADR-0729).
  if (knowledgeRuleScopeProposalFaults(facts).length > 0) {
    // A held proposal had no fault when it was made, so the repository moved on from it: that is no
    // judgment of the rule, and it is proposed again on the current map.
    if (input.heldProposal !== undefined)
      return deriveKnowledgeRuleScope({ rule, repository, ask: input.ask });
    return unchecked();
  }
  const awaitingCheck = {
    status: "awaiting_check" as const,
    proposal: {
      value: proposed.value,
      ...(proposed.source === undefined ? {} : { source: proposed.source }),
    },
  };
  let probeHits: KnowledgeRuleScopeProbeHit[] | null;
  try {
    probeHits = await occurrencesOutsideScope(repository, proposal);
  } catch (error) {
    return {
      ...awaitingCheck,
      searchFailure: new Error("Lervo could not search the repository for a rule's scope.", {
        cause: error,
      }),
    };
  }
  const checked = await input.ask({
    stage: "check",
    systemPrompt: knowledgeRuleScopeCheckInstruction,
    request: knowledgeRuleScopeCheckRequest({
      rule: subject,
      map: repository.map,
      proposal,
      probeHits,
    }),
  });
  if (checked.status === "deferred") return awaitingCheck;
  if (checked.status !== "answered") return unchecked();
  evidenceRefs.push(sha256(canonicalJson(checked.value)));
  answeredBy.push(answered("check", checked.source));
  let check;
  try {
    check = parseKnowledgeRuleScopeCheckResponse(checked.value);
  } catch {
    return unchecked();
  }
  return {
    status: "decided",
    outcome: {
      decision: decideKnowledgeRuleScope({ ...facts, check }),
      evidenceRefs,
      answeredBy,
      inputsDigest,
      ...(probeHits === null ? { leftOutUnsearched: true as const } : {}),
    },
  };
}
