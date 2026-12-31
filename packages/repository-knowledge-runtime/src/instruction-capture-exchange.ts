// ADR-0702: the owner's messages in one work record are one exchange. Capture assesses them
// together, in the order the owner sent them, once the record closes or the owner has been quiet
// in it for a while, so a correction said a minute later wins before anything is stored. No
// message is ever left out: a record whose messages pile up is assessed in batches.
import { inOneOrder } from "@lervo/name-order-contract";
import type { WorkLedger } from "@lervo/repository-knowledge";

import type { QueuedInstructionCapture } from "./instruction-capture-queue.js";

/** How long the owner is quiet in an open record before its messages are assessed. */
export const EXCHANGE_QUIET_MS = 10 * 60 * 1000;
/** The most messages, and the most owner text, one assessment reads. */
export const EXCHANGE_MESSAGES = 16;
export const EXCHANGE_OWNER_BYTES = 24 * 1024;

export interface CaptureExchange {
  /** The owner's earlier messages of the batch, oldest first; the assessed capture is the last. */
  earlier: QueuedInstructionCapture[];
}

// Kept beside the capture, never in its queue record, so no queue file changes shape.
const exchanges = new WeakMap<QueuedInstructionCapture, CaptureExchange>();

/** The exchange `capture` closes, when it is the last of several messages in one record. */
export function exchangeOf(capture: QueuedInstructionCapture): CaptureExchange | undefined {
  return exchanges.get(capture);
}

const saidAt = (capture: QueuedInstructionCapture) => capture.saidAt ?? capture.enqueuedAt;
const bytes = (text: string) => Buffer.byteLength(text, "utf8");

/** The record an app message started or joined, by the message's number. */
function recordOf(ledger: WorkLedger, capture: QueuedInstructionCapture): string | null {
  // A retained request is the owner's words an agent submitted; it is assessed on its own.
  if (capture.retained === true || capture.messageId === undefined) return null;
  const hex = /^msg_([a-f0-9]{24})$/u.exec(capture.messageId)?.[1];
  return hex === undefined ? null : (ledger.messages.get(`pli_${hex}`)?.itemId ?? null);
}

/**
 * The oldest messages that one assessment reads: up to 16, and up to 24 KiB of the owner's text,
 * with at least one message. `full` when the next message would not fit, so the batch is read now.
 */
function firstBatch(members: readonly QueuedInstructionCapture[]) {
  const batch: QueuedInstructionCapture[] = [];
  let used = 0;
  for (const message of members) {
    const size = bytes(message.ownerTurn);
    if (
      batch.length > 0 &&
      (batch.length >= EXCHANGE_MESSAGES || used + size > EXCHANGE_OWNER_BYTES)
    )
      return { batch, full: true };
    batch.push(message);
    used += size;
  }
  return { batch, full: false };
}

/**
 * The queue to assess this cycle, and the messages that wait. A message that joined no record is
 * assessed alone, as before. One record's messages wait while it is open and the owner wrote in
 * it within the quiet time, unless they already fill a batch. Then the oldest batch is read: only
 * its last message is assessed, with the earlier ones as its exchange. A record's later batch
 * waits for the next cycle, so it is assessed against what the earlier one made.
 */
export function groupOwnerRecordExchanges(
  ledger: WorkLedger,
  queue: readonly QueuedInstructionCapture[],
  now: Date,
): {
  queue: QueuedInstructionCapture[];
  waiting: QueuedInstructionCapture[];
  /** ADR-0727: when the first record that waits for its quiet time is released, or null. */
  releaseAt: number | null;
  /** ADR-0736: the open records whose messages wait for them. */
  waitingRecords: string[];
} {
  const groups = new Map<string, QueuedInstructionCapture[]>();
  const ready: QueuedInstructionCapture[] = [];
  for (const capture of queue) {
    const record = recordOf(ledger, capture);
    if (record === null) ready.push(capture);
    else groups.set(record, [...(groups.get(record) ?? []), capture]);
  }
  const waiting: QueuedInstructionCapture[] = [];
  let releaseAt: number | null = null;
  const waitingRecords: string[] = [];
  for (const [record, members] of groups) {
    members.sort((left, right) => inOneOrder(saidAt(left), saidAt(right)));
    const { batch, full } = firstBatch(members);
    const open = ledger.records.get(record)?.state === "open";
    const recent = now.getTime() - Date.parse(saidAt(members.at(-1)!)) < EXCHANGE_QUIET_MS;
    if (!full && open && recent) {
      waiting.push(...members);
      const quietEnds = Date.parse(saidAt(members.at(-1)!)) + EXCHANGE_QUIET_MS;
      releaseAt = releaseAt === null ? quietEnds : Math.min(releaseAt, quietEnds);
      waitingRecords.push(record);
      continue;
    }
    const last = batch.at(-1)!;
    ready.push(last);
    if (batch.length > 1) exchanges.set(last, { earlier: batch.slice(0, -1) });
    waiting.push(...members.slice(batch.length));
  }
  return {
    queue: ready.sort((l, r) => inOneOrder(saidAt(l), saidAt(r))),
    waiting,
    releaseAt,
    waitingRecords,
  };
}

/** What the capture request carries of the exchange `capture` closes. */
export function exchangeRequest(capture: QueuedInstructionCapture): {
  earlierExchange?: { ownerTurn: string; precedingAgentTurn: string | null }[];
} {
  const exchange = exchangeOf(capture);
  if (exchange === undefined || exchange.earlier.length === 0) return {};
  return {
    earlierExchange: exchange.earlier.map((message) => ({
      ownerTurn: message.ownerTurn,
      precedingAgentTurn: message.precedingAgentTurn,
    })),
  };
}

/** The earlier messages of the batch `capture` closes, which settle with it. */
export function exchangeMembers(capture: QueuedInstructionCapture): QueuedInstructionCapture[] {
  return exchangeOf(capture)?.earlier ?? [];
}
