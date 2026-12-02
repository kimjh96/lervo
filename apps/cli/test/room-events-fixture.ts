// The room records Lervo wrote before work records (ADR-0700), as tests of what reads them need them.
import { agentCommitmentEventSchemaVersion, roomEventSchemaVersion } from "@lervo/event-contract";
import type { ProjectStorage } from "@lervo/project-storage";
import {
  roomMentionRecordedEventId,
  type RoomExchangeHeldEventPayload,
  type RoomExchangePausedEventPayload,
  type RoomExchangeReleasedEventPayload,
  type RoomMentionDeliveredEventPayload,
  type RoomMentionFailedEventPayload,
  type RoomMentionRecordedEventPayload,
  type RoomParticipantJoinedEventPayload,
} from "@lervo/schemas";

import { sha256 } from "../src/hosted-session-events.js";

export type RoomEvent =
  | {
      readonly type: "room.participant.joined";
      readonly payload: RoomParticipantJoinedEventPayload;
    }
  | { readonly type: "room.mention.recorded"; readonly payload: RoomMentionRecordedEventPayload }
  | { readonly type: "room.mention.delivered"; readonly payload: RoomMentionDeliveredEventPayload }
  | { readonly type: "room.mention.failed"; readonly payload: RoomMentionFailedEventPayload }
  | { readonly type: "room.exchange.paused"; readonly payload: RoomExchangePausedEventPayload }
  | { readonly type: "room.exchange.held"; readonly payload: RoomExchangeHeldEventPayload }
  | { readonly type: "room.exchange.released"; readonly payload: RoomExchangeReleasedEventPayload };

const POLICY_VERSION = sha256("lervo.room-events.v1");

/**
 * The writer version the held and released records need. They ship in the release of ADR-0696's
 * schema-21 types, so they ride on the same version.
 */
export const roomExchangeHoldEventSchemaVersion = agentCommitmentEventSchemaVersion;

/** The mention a delivery carries: one ID per delivery, which every record of it shares. */
export function mentionIdOf(deliveryId: string): string {
  return `mnt_${sha256(deliveryId).slice("sha256:".length, "sha256:".length + 24)}`;
}

/**
 * An event's ID: a mention's record has the ID its mention derives, so a note's attestation finds
 * it; every other record's ID derives from its type and payload.
 */
export function roomEventId(event: RoomEvent): string {
  return event.type === "room.mention.recorded"
    ? roomMentionRecordedEventId(event.payload.mentionId)
    : `evt_${sha256(JSON.stringify([event.type, event.payload])).slice(7, 39)}`;
}

/**
 * Appends `events`, or nothing when the writer selects a schema below 15. Below 21 it skips the
 * held and released records and appends the rest. Each event's ID derives from its type and
 * payload, so recording the same event again changes nothing.
 */
export function appendRoomEvents(
  storage: Pick<ProjectStorage, "manifest" | "events" | "writableEventSchemaVersion">,
  events: readonly RoomEvent[],
): "recorded" | "inactive" {
  const writer = storage.writableEventSchemaVersion ?? 1;
  if (writer < roomEventSchemaVersion) return "inactive";
  for (const event of events) {
    // Schema 21 adds these two records, and the code of a held message no transcript gave back.
    const held =
      event.type === "room.exchange.held" ||
      event.type === "room.exchange.released" ||
      (event.type === "room.mention.failed" && event.payload.code === "held_text_unreadable");
    if (held && writer < roomExchangeHoldEventSchemaVersion) continue;
    const eventId = roomEventId(event);
    if (storage.events.get(eventId)) continue;
    const digest = sha256(JSON.stringify([event.type, event.payload])).slice(7, 39);
    const anchor =
      "workspaceId" in event.payload ? event.payload.workspaceId : event.payload.mentionId;
    const envelope = {
      eventId,
      projectId: storage.manifest.projectId,
      runId: `run_room_${sha256(anchor).slice(7, 31)}`,
      sessionId: `ses_room_${digest.slice(0, 24)}`,
      occurredAt: event.payload.occurredAt,
      actor: { kind: "system" as const },
      policyVersion: POLICY_VERSION,
    };
    storage.events.append(
      held
        ? {
            ...envelope,
            type: event.type,
            schemaVersion: roomExchangeHoldEventSchemaVersion,
            payload: { ...event.payload },
          }
        : {
            ...envelope,
            type: event.type,
            schemaVersion: roomEventSchemaVersion,
            payload: { ...event.payload },
          },
    );
  }
  return "recorded";
}
