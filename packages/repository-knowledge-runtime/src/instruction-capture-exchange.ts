// ADR-0702: the owner's messages in one work record are one exchange. Capture assesses them
// together, in the order the owner sent them, once the record closes or the owner has been quiet
// in it for a while, so a correction said a minute later wins before anything is stored.
import type { WorkLedger } from "@lervo/repository-knowledge";

import type { QueuedInstructionCapture } from "./instruction-capture-queue.js";

/** How long the owner is quiet in an open record before its messages are assessed. */
export const EXCHANGE_QUIET_MS = 10 * 60 * 1000;
const EXCHANGE_MESSAGES = 16;
const EXCHANGE_OWNER_BYTES = 24 * 1024;

export interface CaptureExchange {
  /** The owner's earlier messages of the exchange, oldest first; the assessed capture is the last. */
  earlier: QueuedInstructionCapture[];
  /** Older messages were left out of the assessment to keep it bounded; they settle with it. */
  omitted: QueuedInstructionCapture[];
}

// Kept beside the capture, never in its queue record, so no queue file changes shape.
const exchanges = new WeakMap<QueuedInstructionCapture, CaptureExchange>();

/** The exchange `capture` closes, when it is the last of several messages in one record. */
export function exchangeOf(capture: QueuedInstructionCapture): CaptureExchange | undefined {
  return exchanges.get(capture);
}

const saidAt = (capture: QueuedInstructionCapture) => capture.saidAt ?? capture.enqueuedAt;
const bytes = (text: string) => Buffer.byteLength(text, "utf8");

/** The open or closed record an app message started or joined, by the message's number. */
function recordOf(ledger: WorkLedger, capture: QueuedInstructionCapture): string | null {
  // A retained request is the owner's words an agent submitted; it is assessed on its own.
  if (capture.retained === true || capture.messageId === undefined) return null;
  const hex = /^msg_([a-f0-9]{24})$/u.exec(capture.messageId)?.[1];
  return hex === undefined ? null : (ledger.messages.get(`pli_${hex}`)?.itemId ?? null);
}

/**
 * The queue to assess this cycle. A message that joined no record is assessed alone, as before.
 * The messages of one record wait while it is open and the owner wrote in it within the quiet
 * time; then only the last is assessed, with the earlier ones as its exchange.
 */
export function groupOwnerRecordExchanges(
  ledger: WorkLedger,
  queue: readonly QueuedInstructionCapture[],
  now: Date,
): { queue: QueuedInstructionCapture[]; waiting: QueuedInstructionCapture[] } {
  const groups = new Map<string, QueuedInstructionCapture[]>();
  const alone: QueuedInstructionCapture[] = [];
  for (const capture of queue) {
    const record = recordOf(ledger, capture);
    if (record === null) alone.push(capture);
    else groups.set(record, [...(groups.get(record) ?? []), capture]);
  }
  const ready: QueuedInstructionCapture[] = [];
  const waiting: QueuedInstructionCapture[] = [];
  for (const [record, members] of groups) {
    members.sort((left, right) => saidAt(left).localeCompare(saidAt(right)));
    const last = members.at(-1)!;
    const open = ledger.records.get(record)?.state === "open";
    if (open && now.getTime() - Date.parse(saidAt(last)) < EXCHANGE_QUIET_MS) {
      waiting.push(...members);
      continue;
    }
    ready.push(last);
    if (members.length === 1) continue;
    // The newest messages that fit, besides the last; older ones are left out but settle with it.
    const earlier: QueuedInstructionCapture[] = [];
    let used = bytes(last.ownerTurn);
    for (const message of members.slice(0, -1).reverse()) {
      used += bytes(message.ownerTurn);
      if (earlier.length + 1 >= EXCHANGE_MESSAGES || used > EXCHANGE_OWNER_BYTES) break;
      earlier.unshift(message);
    }
    const omitted = members.slice(0, members.length - 1 - earlier.length);
    exchanges.set(last, { earlier, omitted });
  }
  return {
    queue: [...alone, ...ready].sort((l, r) => saidAt(l).localeCompare(saidAt(r))),
    waiting,
  };
}

/** What the capture request carries of the exchange `capture` closes. */
export function exchangeRequest(capture: QueuedInstructionCapture): {
  earlierExchange?: { ownerTurn: string; precedingAgentTurn: string | null }[];
  earlierExchangeOmitted?: boolean;
} {
  const exchange = exchangeOf(capture);
  if (exchange === undefined || exchange.earlier.length === 0) return {};
  return {
    earlierExchange: exchange.earlier.map((message) => ({
      ownerTurn: message.ownerTurn,
      precedingAgentTurn: message.precedingAgentTurn,
    })),
    earlierExchangeOmitted: exchange.omitted.length > 0,
  };
}

/** Every message the exchange settles besides `capture` itself. */
export function exchangeMembers(capture: QueuedInstructionCapture): QueuedInstructionCapture[] {
  const exchange = exchangeOf(capture);
  return exchange === undefined ? [] : [...exchange.omitted, ...exchange.earlier];
}
