import type { KnowledgeStoreStorage } from "@lervo/project-storage";

import { recordKnowledgeStoreEvent } from "./knowledge-store.js";

/** One check of a consequential action, as `knowledge.action.checked` records it (events). */
export interface KnowledgeActionCheck {
  actor: "agent" | "unmanaged";
  /** `sha256(<provider session id>)`; required for an agent, absent for an unmanaged actor. */
  sessionDigest?: string;
  checkoutDigest: string;
  action: "commit" | "push" | "merge" | "claim";
  enforcementPoint: "provider_hook" | "git_hook" | "lervo_cli";
  acknowledgedRuleSetDigest: string | null;
  currentRuleSetDigest: string | null;
  outcome: "allowed" | "held" | "failed_open";
  versionVerification: "verified" | "unverified";
}

/**
 * Records a checked action in the knowledge store. Each check is its own event, its time part of
 * its identity: two commits in one second at one checkout are both recorded, a retried record of
 * the same check is not. Only digests and enumerated values are recorded, never a path or command.
 */
export function recordKnowledgeActionCheck(
  storage: KnowledgeStoreStorage,
  check: KnowledgeActionCheck,
  now: Date,
  /** Tells two checks of the same action at the same instant apart, such as replayed marker lines. */
  distinct: number | string = 0,
): string {
  const payload = { ...check, occurredAt: now.toISOString() };
  return recordKnowledgeStoreEvent(storage, "knowledge.action.checked", payload, [
    payload,
    distinct,
  ]);
}
