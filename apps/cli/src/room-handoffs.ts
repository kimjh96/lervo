// The work agents hand out (Lervo ADE rooms, "How an agent starts a conversation"; ADR-0657): the
// first turn of each conversation a turn's agent started, for itself or a teammate to lead, and
// the line a conversation shows for work its agent sent to another.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import { envelopeText } from "./room-envelope.js";
import type { RoomDelivery } from "./room-delivery.js";
import type { PendingDelivery } from "./room-routing-state.js";
import type { SendLine, SendOffer } from "./room-send-desk.js";
import type { SendRelation } from "./room-send-types.js";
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

/** A quiet line about work that was handed out. */
export interface HandOffLine {
  readonly code: string;
  readonly parameters: Record<string, string | number>;
}

/** One handed-out turn: its delivery, the line it leaves here, and the line it opens with there. */
export interface HandOff {
  readonly delivery: RoomDelivery;
  /** When its work was prepared. */
  readonly sentAtMs: number;
  readonly line: HandOffLine;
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

/** What routing keeps of an offered delivery of sent work until the session host sends it. */
export function offeredDelivery(offer: SendOffer): Omit<PendingDelivery, "atMs"> {
  return {
    deliveryId: offer.deliveryId,
    depth: 0,
    from: offer.from,
    members: offer.members,
    ...(offer.source === undefined
      ? {}
      : {
          origin: {
            code: "work_sent_from",
            workspace: offer.source,
            ...(offer.relation === undefined ? {} : { relation: offer.relation }),
          },
        }),
  };
}

/** The line the sender's conversation shows for a send; `agent` is the sender's name there. */
export function sendLine(line: SendLine, agent: string | null): HandOffLine {
  return {
    code: line.code,
    parameters: {
      agent: agent ?? line.sentBy,
      title: line.title,
      workspace: line.workspaceId,
      // Between one lead's conversations the lines name how they relate, not who sent (ADR-0670).
      ...(line.relation === undefined ? {} : { relation: towardTarget(line.relation) }),
      ...(line.reason === undefined ? {} : { reason: line.reason }),
      ...(line.notBeforeMs === undefined ? {} : { notBefore: line.notBeforeMs }),
    },
  };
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
  notice: (code: string, parameters: Record<string, string | number>) => HostedDecodedEvent,
): { events: HostedDecodedEvent[]; deliveries: RoomDelivery[] } {
  return {
    events: handOffs.map((handOff) => notice(handOff.line.code, handOff.line.parameters)),
    deliveries: handOffs.map((handOff) => handOff.delivery),
  };
}
