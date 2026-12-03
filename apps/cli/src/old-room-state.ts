// What the room's routing file held before work records (ADR-0700): the answers agents owed and the
// messages that were held. Only the move of old records reads it, and nothing writes it.
import { dirname, resolve } from "node:path";

import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";

export function roomRoutingPath(environment: NodeJS.ProcessEnv = process.env): string {
  return resolve(dirname(hostedLaunchRecordsPath(environment)), "room-routing.json");
}

/** One agent that owed an answer in a conversation, and one agent waiting for it. */
export interface OwedAnswer {
  readonly workspaceId: string;
  readonly agentId: string;
  readonly waiting: string;
  readonly atMs: number;
}

/** A held message: where its reader is, and what finds its words in the sender's transcript. */
export interface OldHeldMessage {
  readonly deliveryId: string;
  /** The sender's display name. */
  readonly from: string;
  readonly sentAtMs?: number;
  readonly atMs: number;
  readonly heldFor: {
    readonly workspaceId: string;
    readonly agentId: string;
    readonly digest?: string;
    readonly fromRole?: string;
    readonly fromSessionId?: string;
    /** For Lervo's line held in place of a message no transcript gave back. */
    readonly lostFrom?: string;
    readonly lostAtMs?: number;
  };
}

/** A reader's oldest held messages, of which only the number was kept. */
export interface OldCountedMessages {
  readonly workspaceId: string;
  readonly agentId: string;
  readonly count: number;
  readonly senders: readonly string[];
  readonly oldestAtMs: number;
}

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const time = (value: unknown): value is number => typeof value === "number" && value >= 0;
const optional = (value: unknown, is: (value: unknown) => boolean) =>
  value === undefined || is(value);
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;

export function isOwed(value: unknown): value is OwedAnswer {
  const owed = record(value);
  return (
    owed !== null &&
    text(owed.workspaceId) &&
    text(owed.agentId) &&
    text(owed.waiting) &&
    time(owed.atMs)
  );
}

export function isHeld(value: unknown): value is OldHeldMessage {
  const message = record(value);
  const held = record(message?.heldFor);
  return (
    message !== null &&
    held !== null &&
    text(message.deliveryId) &&
    text(message.from) &&
    time(message.atMs) &&
    optional(message.sentAtMs, time) &&
    text(held.workspaceId) &&
    text(held.agentId) &&
    optional(held.digest, text) &&
    optional(held.fromRole, text) &&
    optional(held.fromSessionId, text) &&
    optional(held.lostFrom, text) &&
    optional(held.lostAtMs, time)
  );
}

export function isCounted(value: unknown): value is OldCountedMessages {
  const counted = record(value);
  return (
    counted !== null &&
    text(counted.workspaceId) &&
    text(counted.agentId) &&
    time(counted.count) &&
    counted.count > 0 &&
    Array.isArray(counted.senders) &&
    counted.senders.every(text) &&
    time(counted.oldestAtMs)
  );
}
