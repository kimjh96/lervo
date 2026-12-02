// A conversation note's provenance (ADR-0454; Lervo ADE rooms, "Memory from conversation"): an
// agent's own summary after a turn delivered to it in a conversation. The agent wrote the words,
// so no review can attest them; a receipt attests where they came from instead.
import { roomMentionRecordedEventId } from "@lervo/schemas";

import type { AgentContextEventEnvelope } from "./agent-context-types.js";

/**
 * A conversation note's subject: its conversation's hex, then the hex of the work it is about, or of
 * the mention before work records. Both are
 * identifiers, so a subject that syncs never carries a fragment of the conversation.
 */
const NOTE_SUBJECT = /^conversation\/([a-f0-9]{24})\/([a-f0-9]{24})$/u;

/** The longest a note may last after its observation. */
export const CONVERSATION_NOTE_LIFETIME_MS = 30 * 86_400_000;
/** The most bytes a note's summary holds: 512 characters in any script. */
export const CONVERSATION_NOTE_SUMMARY_BYTES = 2_048;

/**
 * The subject key of the note on `about`, work (`pli_` and 24 hex) or a mention (`mnt_` and 24 hex),
 * in conversation `workspaceId` (`wsp_` and 24 hex).
 */
export function conversationNoteSubject(workspaceId: string, about: string): string {
  return `conversation/${workspaceId.slice("wsp_".length)}/${about.slice("pli_".length)}`;
}

/** The parts of a promotion a conversation note's provenance binds. */
interface NotePayload {
  readonly agentId: string;
  readonly layer: string;
  readonly subjectKey?: string | undefined;
  readonly sensitivity?: string | undefined;
  readonly confidence?: string | undefined;
  readonly expiresAt?: string | null | undefined;
  readonly observedAt?: string | undefined;
  readonly summaryByteCount?: number | undefined;
  readonly source: {
    readonly kind: string;
    readonly sourceId: string;
    readonly contentHash: string;
  };
  readonly reviewEventId: string;
  readonly reviewEventHash: string;
  readonly promotedAt: string;
}

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};

/**
 * Whether the note is self-reported work memory: medium, internal, short, and expiring within 30
 * days.
 */
function selfReported(payload: NotePayload): boolean {
  const observed = Date.parse(payload.observedAt ?? "");
  const expires = Date.parse(payload.expiresAt ?? "");
  return (
    payload.layer === "work" &&
    payload.confidence === "medium" &&
    payload.sensitivity === "internal" &&
    typeof payload.summaryByteCount === "number" &&
    payload.summaryByteCount <= CONVERSATION_NOTE_SUMMARY_BYTES &&
    expires > observed &&
    expires <= observed + CONVERSATION_NOTE_LIFETIME_MS
  );
}

/**
 * Whether a conversation note's receipt attests it (ADR-0648). It holds only for self-reported
 * work memory. The receipt is its source and its review, recorded before the promotion and observed
 * no later than the note: the agent's own result on the work the subject names, in the conversation
 * it names (ADR-0700). Before work records it was a `room.mention.delivered` of a mention another
 * agent made of this one there. Any lookup that fails refuses the note.
 */
export function conversationNoteAttested(
  payload: NotePayload,
  promotion: AgentContextEventEnvelope,
  review: AgentContextEventEnvelope,
  eventById: (eventId: string) => AgentContextEventEnvelope | undefined,
): boolean {
  const subject = NOTE_SUBJECT.exec(payload.subjectKey ?? "");
  const receipt = record(review.payload);
  if (
    subject === null ||
    !selfReported(payload) ||
    !(review.seq < promotion.seq) ||
    payload.source.kind !== "event" ||
    payload.source.sourceId !== payload.reviewEventId ||
    payload.source.contentHash !== payload.reviewEventHash ||
    typeof receipt.occurredAt !== "string" ||
    !(Date.parse(receipt.occurredAt) <= Date.parse(payload.observedAt ?? "")) ||
    !(Date.parse(receipt.occurredAt) <= Date.parse(payload.promotedAt))
  )
    return false;
  const [, conversation, about] = subject;
  if (review.type === "plan.work.changed")
    return resultOf(receipt, {
      agentId: payload.agentId,
      workspaceId: `wsp_${conversation}`,
      itemId: `pli_${about}`,
    });
  return (
    review.type === "room.mention.delivered" &&
    receipt.mentionId === `mnt_${about}` &&
    mentioned(payload.agentId, `wsp_${conversation}`, receipt.mentionId, review, eventById)
  );
}

/** Whether a change of a work record is the agent's own result on that work (ADR-0700). */
function resultOf(
  change: Record<string, unknown>,
  of: { readonly agentId: string; readonly workspaceId: string; readonly itemId: string },
): boolean {
  const work = record(change.record);
  return (
    work.itemId === of.itemId &&
    work.result !== null &&
    [record(change.by), record(work.worker)].every(
      (party) =>
        party.kind === "agent" &&
        party.agentId === of.agentId &&
        party.workspaceId === of.workspaceId,
    )
  );
}

function mentioned(
  agentId: string,
  workspaceId: string,
  mentionId: string,
  review: AgentContextEventEnvelope,
  eventById: (eventId: string) => AgentContextEventEnvelope | undefined,
): boolean {
  const mention = eventById(roomMentionRecordedEventId(mentionId));
  const recorded = record(mention?.payload);
  return (
    mention?.type === "room.mention.recorded" &&
    mention.seq < review.seq &&
    recorded.mentionId === mentionId &&
    recorded.toAgentId === agentId &&
    typeof recorded.fromAgentId === "string" &&
    recorded.fromAgentId !== recorded.toAgentId &&
    recorded.workspaceId === workspaceId
  );
}
