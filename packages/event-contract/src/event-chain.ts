import { createHash } from "node:crypto";

import {
  type EventEnvelope,
  type EventEnvelopeV1,
  type EventEnvelopeV2,
  type EventEnvelopeV3,
  type EventEnvelopeV4,
  type EventEnvelopeV5,
  type EventEnvelopeV6,
  type EventEnvelopeV7,
  type EventEnvelopeV8,
  type EventEnvelopeV9,
  type EventEnvelopeV10,
  type EventEnvelopeV11,
  type EventEnvelopeV12,
  type EventEnvelopeV13,
  type EventEnvelopeV14,
  type EventEnvelopeV15,
  type EventEnvelopeV16,
  type EventEnvelopeV17,
  type EventEnvelopeV18,
  type EventEnvelopeV19,
  type EventEnvelopeV20,
  type EventEnvelopeV21,
  type EventEnvelopeV22,
  type EventEnvelopeV23,
  type EventEnvelopeV24,
  type EventEnvelopeV25,
  type EventEnvelopeV26,
  type EventEnvelopeV27,
  type EventEnvelopeV28,
  type EventEnvelopeV29,
  type EventEnvelopeV30,
  type EventEnvelopeV31,
  type EventEnvelopeV32,
  type EventEnvelopeV33,
  type EventEnvelopeV34,
  type EventEnvelopeV35,
} from "@lervo/schemas";

import { canonicalJson } from "./canonical-json.js";

type EventDraftFor<T> = Omit<T, "seq" | "previousHash" | "eventHash" | "payload"> & {
  payload: Readonly<Record<string, unknown>>;
};

export type EventDraftV1 = EventDraftFor<EventEnvelopeV1>;
export type EventDraftV2 = EventDraftFor<EventEnvelopeV2>;
export type EventDraftV3 = EventDraftFor<EventEnvelopeV3>;
export type EventDraftV4 = EventDraftFor<EventEnvelopeV4>;
export type EventDraftV5 = EventDraftFor<EventEnvelopeV5>;
export type EventDraftV6 = EventDraftFor<EventEnvelopeV6>;
export type EventDraftV7 = EventDraftFor<EventEnvelopeV7>;
export type EventDraftV8 = EventDraftFor<EventEnvelopeV8>;
export type EventDraftV9 = EventDraftFor<EventEnvelopeV9>;
export type EventDraftV10 = EventDraftFor<EventEnvelopeV10>;
export type EventDraftV11 = EventDraftFor<EventEnvelopeV11>;
export type EventDraftV12 = EventDraftFor<EventEnvelopeV12>;
export type EventDraftV13 = EventDraftFor<EventEnvelopeV13>;
export type EventDraftV14 = EventDraftFor<EventEnvelopeV14>;
export type EventDraftV15 = EventDraftFor<EventEnvelopeV15>;
export type EventDraftV16 = EventDraftFor<EventEnvelopeV16>;
export type EventDraftV17 = EventDraftFor<EventEnvelopeV17>;
export type EventDraftV18 = EventDraftFor<EventEnvelopeV18>;
export type EventDraftV19 = EventDraftFor<EventEnvelopeV19>;
export type EventDraftV20 = EventDraftFor<EventEnvelopeV20>;
export type EventDraftV21 = EventDraftFor<EventEnvelopeV21>;
export type EventDraftV22 = EventDraftFor<EventEnvelopeV22>;
export type EventDraftV23 = EventDraftFor<EventEnvelopeV23>;
export type EventDraftV24 = EventDraftFor<EventEnvelopeV24>;
export type EventDraftV25 = EventDraftFor<EventEnvelopeV25>;
export type EventDraftV26 = EventDraftFor<EventEnvelopeV26>;
export type EventDraftV27 = EventDraftFor<EventEnvelopeV27>;
export type EventDraftV28 = EventDraftFor<EventEnvelopeV28>;
export type EventDraftV29 = EventDraftFor<EventEnvelopeV29>;
export type EventDraftV30 = EventDraftFor<EventEnvelopeV30>;
export type EventDraftV31 = EventDraftFor<EventEnvelopeV31>;
export type EventDraftV32 = EventDraftFor<EventEnvelopeV32>;
export type EventDraftV33 = EventDraftFor<EventEnvelopeV33>;
export type EventDraftV34 = EventDraftFor<EventEnvelopeV34>;
export type EventDraftV35 = EventDraftFor<EventEnvelopeV35>;
export type EventDraft =
  | EventDraftV1
  | EventDraftV2
  | EventDraftV3
  | EventDraftV4
  | EventDraftV5
  | EventDraftV6
  | EventDraftV7
  | EventDraftV8
  | EventDraftV9
  | EventDraftV10
  | EventDraftV11
  | EventDraftV12
  | EventDraftV13
  | EventDraftV14
  | EventDraftV15
  | EventDraftV16
  | EventDraftV17
  | EventDraftV18
  | EventDraftV19
  | EventDraftV20
  | EventDraftV21
  | EventDraftV22
  | EventDraftV23
  | EventDraftV24
  | EventDraftV25
  | EventDraftV26
  | EventDraftV27
  | EventDraftV28
  | EventDraftV29
  | EventDraftV30
  | EventDraftV31
  | EventDraftV32
  | EventDraftV33
  | EventDraftV34
  | EventDraftV35;

export type EventHashInput = Omit<EventEnvelope, "eventHash">;

function sha256(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

export function eventWithoutHash(event: EventEnvelope): EventHashInput {
  const { eventHash: _eventHash, ...withoutHash } = event;
  return withoutHash;
}

export function computeEventHash(event: EventHashInput): string {
  return sha256(canonicalJson(event));
}

export function eventIdentity(
  event: EventDraft | EventEnvelope,
  payload: Readonly<Record<string, unknown>>,
): string {
  return canonicalJson({
    eventId: event.eventId,
    projectId: event.projectId,
    runId: event.runId,
    sessionId: event.sessionId,
    type: event.type,
    occurredAt: event.occurredAt,
    actor: event.actor,
    schemaVersion: event.schemaVersion,
    policyVersion: event.policyVersion,
    payload,
  });
}
