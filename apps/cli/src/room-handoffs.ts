// The work a finished turn hands out (Lervo ADE rooms, "How an agent starts a conversation";
// ADR-0657): the first turn of each conversation its agent started, for itself or a teammate to
// lead, and each request it sent to a conversation a teammate already leads. Each becomes a
// delivery to the lead and a line in both conversations.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import { envelopeText } from "./room-envelope.js";
import type { RoomDelivery } from "./room-delivery.js";
import type { PendingDelivery } from "./room-routing-state.js";
import type { PendingSend, SendRelation } from "./room-sends.js";
import { type PendingStart, starterOf } from "./room-starts.js";
import type { TeamAgent } from "./workspace-participants.js";

/** The line a handed-out turn opens with in the conversation it reaches. */
export interface HandOffOrigin {
  readonly code: "conversation_started_by" | "work_sent_from" | "reported_from" | "answered_from";
  /** The conversation it came from, which the line opens. */
  readonly workspace: string;
  /** For work one lead sent between its own conversations: where that conversation sits. */
  readonly relation?: SendRelation;
}

/** The target as the sending conversation sees it: the reverse of the target's view. */
function towardTarget(relation: SendRelation): SendRelation {
  return relation === "sub" ? "parent" : relation === "parent" ? "sub" : "own";
}

/** One handed-out turn: its delivery, the line it leaves here, and the line it opens with there. */
export interface HandOff {
  readonly delivery: RoomDelivery;
  /** When its work was prepared. */
  readonly sentAtMs: number;
  readonly line: { readonly code: string; readonly parameters: Record<string, string> };
  readonly origin: HandOffOrigin;
}

/** The conversations `self` started that its turn's end opens. */
export function startHandOffs(
  self: TeamAgent,
  workspaceId: string,
  starts: readonly PendingStart[],
  newId: () => string,
): HandOff[] {
  return starts
    .filter((start) => starterOf(start) === self.agentId)
    .map((start) => ({
      sentAtMs: Date.parse(start.preparedAt),
      delivery: {
        deliveryId: newId(),
        workspaceId: start.workspaceId,
        agentId: start.agentId,
        sessionId: null,
        text: envelopeText({
          from: self.displayName,
          role: self.roleName,
          message: start.text,
          sentAtMs: Date.parse(start.preparedAt),
          recent: [],
          reason: start.agentId === self.agentId ? "start" : "handed",
        }),
      },
      line: {
        code: "conversation_started",
        parameters: { agent: self.displayName, title: start.title, workspace: start.workspaceId },
      },
      origin: { code: "conversation_started_by", workspace: workspaceId },
    }));
}

/** The work `self` sent to teammates' conversations that its turn's end delivers. */
export function sendHandOffs(
  self: TeamAgent,
  workspaceId: string,
  sends: readonly PendingSend[],
  newId: () => string,
): HandOff[] {
  return sends
    .filter((send) => send.sentBy === self.agentId)
    .map((send) => ({
      sentAtMs: Date.parse(send.preparedAt),
      delivery: {
        deliveryId: newId(),
        workspaceId: send.workspaceId,
        agentId: send.agentId,
        sessionId: send.sessionId,
        text: envelopeText({
          from: self.displayName,
          role: self.roleName,
          message: send.text,
          sentAtMs: Date.parse(send.preparedAt),
          recent: [],
          source: workspaceId,
          ...(send.from === undefined
            ? { reason: "sent" as const }
            : {
                reason: "sent_own" as const,
                fromConversation: { title: send.from.title, relation: send.from.relation },
              }),
        }),
      },
      // Between one lead's conversations the lines name how they relate, not who sent (ADR-0670).
      line: {
        code: "work_sent",
        parameters: {
          agent: self.displayName,
          title: send.title,
          workspace: send.workspaceId,
          ...(send.from === undefined ? {} : { relation: towardTarget(send.from.relation) }),
        },
      },
      origin: {
        code: "work_sent_from",
        workspace: workspaceId,
        ...(send.from === undefined ? {} : { relation: send.from.relation }),
      },
    }));
}

/** What the routing state keeps of a handed-out turn until it is delivered. */
export function handedOut(handOff: HandOff, from: string): Omit<PendingDelivery, "atMs"> {
  return {
    deliveryId: handOff.delivery.deliveryId,
    depth: 0,
    from,
    origin: handOff.origin,
    ...(Number.isFinite(handOff.sentAtMs) ? { sentAtMs: handOff.sentAtMs } : {}),
  };
}

/** The events and deliveries of `handOffs`, as a finished turn returns them. */
export function handOffOutput(
  handOffs: readonly HandOff[],
  notice: (code: string, parameters: Record<string, string>) => HostedDecodedEvent,
): { events: HostedDecodedEvent[]; deliveries: RoomDelivery[] } {
  return {
    events: handOffs.map((handOff) => notice(handOff.line.code, handOff.line.parameters)),
    deliveries: handOffs.map((handOff) => handOff.delivery),
  };
}
