import {
  MAXIMUM_CAPTURED_AGENT_TURN_BYTES,
  MAXIMUM_CAPTURED_OWNER_TURN_BYTES,
  MAXIMUM_CITED_SECTIONS,
  sha256,
  type InstructionCaptureSurface,
} from "@lervo/repository-knowledge";

/**
 * The shape of one queued owner turn (ADR-0467) and the check every read applies to it: a record
 * that fails is skipped, never repaired, so a hand-edited or older file cannot reach assessment.
 */
export const CAPTURE_ID = /^kcap_[a-f0-9]{24}$/u;
export const RULE_ID = /^rule_[a-f0-9]{24}$/u;

export interface QueuedInstructionCapture {
  schemaVersion: 1;
  captureId: string;
  source: InstructionCaptureSurface;
  provider: "codex" | "claude" | null;
  ownerTurn: string;
  precedingAgentTurn: string | null;
  /** sha256 of the owner turn; the only coordinate events may carry. */
  promptDigest: string;
  conversation: { conversationEventId: string; agentId: string | null } | null;
  /**
   * ADR-0693 decision 2: the agent the owner's turn is addressed to, when the turn was typed into
   * a session that runs as that agent, so its preceding turn is that agent's own.
   */
  addressedAgentId?: string;
  /** The number the app gave the owner's words; none for a turn typed in a terminal. */
  messageId?: string;
  /** When the owner sent the numbered words, which may be well before `enqueuedAt`. */
  saidAt?: string;
  enqueuedAt: string;
  expiresAt: string;
  attempts: number;
  /**
   * ADR-0561: an explicitly submitted owner rule whose grounding or fidelity check could not
   * finish. It never expires, is never evicted, and is retried with backoff until it is stored.
   */
  retained?: true;
  /**
   * The retained turn is the owner's own, checked when it was queued. A retained record without it
   * holds whatever an agent submitted before that check, so it waits unassessed.
   */
  ownerVerified?: true;
  /** With `ownerVerified`: the app's numbers of the owner's messages the text came from. */
  messageIds?: string[];
  /** What the agent asked to store, held visibly if the owner's words alone state no rule. */
  proposedRule?: { title: string; statement: string };
  /** Why the rule is not stored, once it is settled and only waits for room to be held. */
  waitsForRoom?: string;
  /**
   * Stored content the turn needs did not open when it was settled: how that failed, since when,
   * and how many tries found it so. None of them is a failed attempt of the turn.
   */
  contentWait?: { cause: string; since: string; tries: number };
  /** The earliest next try of a retained record that failed, or of a turn with `contentWait`. */
  nextAttemptAt?: string;
  /**
   * ADR-0561: the independent cross-check rejected this turn's first normalization. The turn
   * regenerates once with these reasons as evidence; a second disagreement holds it as debt.
   */
  crossCheckDisagreement?: { reasonIds: string[] };
  /**
   * ADR-0809: with `retained`, the canonical sections the owner's words point to, by path and
   * heading. The assessment and the cross-check read them as they are when the record is assessed.
   */
  citedSections?: Array<{ path: string; heading: string }>;
  /**
   * ADR-0809: with `citedSections`, the rule these words were stored as, which a changed section
   * no longer agrees with. The rule stated again replaces it; until then it stays in force.
   */
  restates?: string;
}

function validCitedSections(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= MAXIMUM_CITED_SECTIONS &&
    value.every(
      (section: { path?: unknown; heading?: unknown } | null) =>
        typeof section === "object" &&
        section !== null &&
        typeof section.path === "string" &&
        typeof section.heading === "string",
    )
  );
}

function validContentWait(value: QueuedInstructionCapture["contentWait"] | null): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof value.cause === "string" &&
    typeof value.since === "string" &&
    Number.isFinite(Date.parse(value.since)) &&
    Number.isSafeInteger(value.tries) &&
    value.tries > 0
  );
}

export function validCapture(value: unknown): value is QueuedInstructionCapture {
  const item = value as Partial<QueuedInstructionCapture> | null;
  return (
    item !== null &&
    typeof item === "object" &&
    item.schemaVersion === 1 &&
    typeof item.captureId === "string" &&
    CAPTURE_ID.test(item.captureId) &&
    (item.source === "terminal_prompt" || item.source === "conversation") &&
    typeof item.ownerTurn === "string" &&
    item.ownerTurn.trim() !== "" &&
    Buffer.byteLength(item.ownerTurn) <= MAXIMUM_CAPTURED_OWNER_TURN_BYTES &&
    (item.precedingAgentTurn === null ||
      (typeof item.precedingAgentTurn === "string" &&
        Buffer.byteLength(item.precedingAgentTurn) <= MAXIMUM_CAPTURED_AGENT_TURN_BYTES)) &&
    item.promptDigest === sha256(item.ownerTurn) &&
    typeof item.enqueuedAt === "string" &&
    Number.isFinite(Date.parse(item.enqueuedAt)) &&
    typeof item.expiresAt === "string" &&
    Number.isFinite(Date.parse(item.expiresAt)) &&
    Number.isSafeInteger(item.attempts) &&
    (item.attempts ?? -1) >= 0 &&
    (item.retained === undefined || item.retained === true) &&
    (item.ownerVerified === undefined || item.ownerVerified === true) &&
    (item.saidAt === undefined || typeof item.saidAt === "string") &&
    (item.messageIds === undefined ||
      (Array.isArray(item.messageIds) &&
        item.messageIds.every((id) => typeof id === "string" && /^msg_[a-f0-9]{24}$/u.test(id)))) &&
    (item.proposedRule === undefined ||
      (typeof item.proposedRule === "object" &&
        item.proposedRule !== null &&
        typeof item.proposedRule.title === "string" &&
        typeof item.proposedRule.statement === "string")) &&
    (item.contentWait === undefined || validContentWait(item.contentWait)) &&
    (item.waitsForRoom === undefined || typeof item.waitsForRoom === "string") &&
    (item.addressedAgentId === undefined ||
      (typeof item.addressedAgentId === "string" &&
        /^agt_[a-z0-9]{24}$/u.test(item.addressedAgentId))) &&
    (item.messageId === undefined ||
      (typeof item.messageId === "string" && /^msg_[a-f0-9]{24}$/u.test(item.messageId))) &&
    (item.nextAttemptAt === undefined ||
      (typeof item.nextAttemptAt === "string" &&
        Number.isFinite(Date.parse(item.nextAttemptAt)))) &&
    (item.crossCheckDisagreement === undefined ||
      (typeof item.crossCheckDisagreement === "object" &&
        item.crossCheckDisagreement !== null &&
        Array.isArray(item.crossCheckDisagreement.reasonIds) &&
        item.crossCheckDisagreement.reasonIds.length <= 8 &&
        item.crossCheckDisagreement.reasonIds.every(
          (reason) => typeof reason === "string" && reason.length <= 160,
        ))) &&
    (item.citedSections === undefined ||
      (item.retained === true && validCitedSections(item.citedSections))) &&
    (item.restates === undefined ||
      (item.citedSections !== undefined &&
        typeof item.restates === "string" &&
        RULE_ID.test(item.restates)))
  );
}
