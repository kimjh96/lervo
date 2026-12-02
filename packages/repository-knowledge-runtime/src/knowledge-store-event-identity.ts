// How a store event that names no version is identified (ADR-0687): by its type and an identity
// without its time, so recording the same occurrence again is the same event, and a writer can ask
// whether one was already recorded before it acts on it.
import { sha256 } from "@lervo/repository-knowledge";

/** The store events recorded outside a version. */
export type VersionlessKnowledgeStoreEventType =
  | "knowledge.rule.violation_observed"
  | "knowledge.migration.recorded"
  | "knowledge.store.merged"
  | "knowledge.proposal.recorded"
  | "knowledge.action.checked"
  | "knowledge.delivery.acknowledged";

/** The 32 hex digits a store event's IDs carry, from its type and identity. */
export function knowledgeStoreEventDigest(type: string, identity: unknown): string {
  return sha256(JSON.stringify([type, identity])).slice(7, 39);
}

/** The ID of the event recorded for `identity`. */
export function knowledgeStoreEventId(type: string, identity: unknown): string {
  return `evt_${knowledgeStoreEventDigest(type, identity)}`;
}
