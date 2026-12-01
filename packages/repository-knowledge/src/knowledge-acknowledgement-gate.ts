// The acknowledgement gate (ADR-0687, delivery, "Acknowledgement" and "Enforcement points"): what
// a session's rules are compared from, and whether a commit, push, merge, or claim is held.
import {
  knowledgeDeliverySetDigest,
  knowledgeRuleSetDigest,
  type KnowledgeAcknowledgement,
  type KnowledgeAuthority,
  type KnowledgeItem,
  type KnowledgeStoreLedger,
} from "./knowledge-store-ledger.js";

/** What a session holds rules against: the digest delivery compares and the owner rules' text. */
export interface KnowledgeGateDigests {
  /** The owner rules and their lifecycle profiles; equal to `ruleSetDigest` without profiles. */
  deliverySetDigest: string;
  /** The owner rules' text alone, the digest released readers know. */
  ruleSetDigest: string;
}

/**
 * Where a session's comparison starts.
 *
 * - `acknowledgement`: the session ran `lervo knowledge ack`, and the version it named restores to
 *   the rule text it recorded.
 * - `baseline`: the session never acknowledged; it compares from the delivery set it was first
 *   given. A baseline is not an acknowledgement and is never recorded as one.
 * - `none`: neither; the session never received rules.
 */
export type KnowledgeGateBasis =
  | { kind: "acknowledgement"; version: number; digests: KnowledgeGateDigests }
  | { kind: "baseline"; deliverySetDigest: string }
  | { kind: "none" };

const DELIVERED_KINDS = new Set(["owner_rule", "rule_profile"]);

/** The owner rules and profiles as they were at `version`, from the versions' item changes. */
function deliveredItemsAt(
  ledger: Pick<KnowledgeStoreLedger, "versions">,
  version: number,
): KnowledgeItem[] {
  const items = new Map<string, KnowledgeItem>();
  for (const published of ledger.versions) {
    if (published.version > version) break;
    for (const change of published.itemChanges) {
      if (!DELIVERED_KINDS.has(change.kind)) continue;
      if (change.contentHash === null) items.delete(change.itemId);
      else
        items.set(change.itemId, {
          itemId: change.itemId,
          kind: change.kind,
          contentHash: change.contentHash,
        });
    }
  }
  return [...items.values()];
}

/**
 * The digests a session acknowledged, or null when its acknowledgement cannot be the basis.
 *
 * While the repository holds its rules, the acknowledgement recorded the checkout's rule files,
 * which have no profiles, so its digest is compared as it is. In the store, the delivery set is
 * restored at the acknowledged version, and used only when that version's rule text is the text
 * the acknowledgement recorded: an acknowledgement made while the repository held the rules names
 * a store version whose history is another set, and is no basis once the repository has moved.
 */
export function acknowledgedKnowledgeDigests(
  ledger: Pick<KnowledgeStoreLedger, "versions">,
  authority: KnowledgeAuthority,
  acknowledgement: Pick<KnowledgeAcknowledgement, "version" | "ruleSetDigest"> | undefined,
): KnowledgeGateDigests | null {
  if (acknowledgement === undefined) return null;
  if (authority === "repository")
    return {
      deliverySetDigest: acknowledgement.ruleSetDigest,
      ruleSetDigest: acknowledgement.ruleSetDigest,
    };
  const items = deliveredItemsAt(ledger, acknowledgement.version);
  if (knowledgeRuleSetDigest(items) !== acknowledgement.ruleSetDigest) return null;
  return {
    deliverySetDigest: knowledgeDeliverySetDigest(items),
    ruleSetDigest: acknowledgement.ruleSetDigest,
  };
}

/** The basis a session is compared from: its acknowledgement, else its baseline, else none. */
export function knowledgeGateBasis(input: {
  acknowledgement: { version: number; digests: KnowledgeGateDigests } | null;
  baselineDeliverySetDigest: string | null;
}): KnowledgeGateBasis {
  if (input.acknowledgement !== null) return { kind: "acknowledgement", ...input.acknowledgement };
  if (input.baselineDeliverySetDigest !== null)
    return { kind: "baseline", deliverySetDigest: input.baselineDeliverySetDigest };
  return { kind: "none" };
}

/** The delivery-set digest a basis compares, or null for a session that never received rules. */
export function knowledgeGateBasisDigest(basis: KnowledgeGateBasis): string | null {
  if (basis.kind === "acknowledgement") return basis.digests.deliverySetDigest;
  if (basis.kind === "baseline") return basis.deliverySetDigest;
  return null;
}

/** Who acts: an agent session Lervo identifies, or anyone else, a person included. */
export type KnowledgeGateActor = "agent" | "unmanaged";

export interface KnowledgeGateDecision {
  outcome: "allowed" | "held";
  /**
   * The rule text the session acknowledged, as `knowledge.action.checked` records it; null when
   * the session never acknowledged, including one compared from its baseline.
   */
  acknowledgedRuleSetDigest: string | null;
  currentRuleSetDigest: string;
  basis: KnowledgeGateBasis["kind"];
}

/**
 * Whether a consequential action runs (delivery, "Enforcement points"). Digests are compared,
 * never version numbers, so a version that changes only rebuildable items holds nothing. An actor
 * Lervo does not identify as an agent session is never held: the gate is a backstop, not an
 * admission gate on a person.
 */
export function decideKnowledgeGate(input: {
  actor: KnowledgeGateActor;
  basis: KnowledgeGateBasis;
  current: KnowledgeGateDigests;
}): KnowledgeGateDecision {
  const acknowledgedRuleSetDigest =
    input.basis.kind === "acknowledgement" ? input.basis.digests.ruleSetDigest : null;
  const decided = (outcome: KnowledgeGateDecision["outcome"]): KnowledgeGateDecision => ({
    outcome,
    acknowledgedRuleSetDigest: input.actor === "agent" ? acknowledgedRuleSetDigest : null,
    currentRuleSetDigest: input.current.ruleSetDigest,
    basis: input.basis.kind,
  });
  if (input.actor === "unmanaged") return decided("allowed");
  return decided(
    knowledgeGateBasisDigest(input.basis) === input.current.deliverySetDigest ? "allowed" : "held",
  );
}
