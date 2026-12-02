// What the store offers one recipient now (ADR-0698): the batch it saves next, and the saved
// batches that are due again. It decides from what it is given and changes only the index.
import { createHash } from "node:crypto";

import { dissolved } from "./room-send-index.js";
import {
  deliveryText,
  fileText,
  fitsWhole,
  partTexts,
  type SendMessage,
} from "./room-send-text.js";
import type { PendingSend, SendBatch, SendEntry, SendIndex } from "./room-send-types.js";
import type { SendRecipient } from "./room-send-recipient.js";
import { longSendPath } from "./room-send-long.js";

/** After this long without a receipt, the next batch goes out too. */
export const UNCONFIRMED_MS = 60 * 60 * 1000;
const FIRST_AGAIN_MS = 5 * 60 * 1000;
const LAST_AGAIN_MS = 60 * 60 * 1000;

const ms = (at: string): number => Date.parse(at);
const iso = (atMs: number): string => new Date(atMs).toISOString();

/** The messages of `workspaceId` that wait for a batch, oldest first. */
export function readyFor(index: SendIndex, workspaceId: string): SendEntry[] {
  return index.entries
    .filter((entry) => entry.workspaceId === workspaceId && entry.state === "ready")
    .sort((a, b) => ms(a.preparedAt) - ms(b.preparedAt));
}

/** The conversations that messages or saved batches wait for. */
export function waitingRecipients(index: SendIndex): string[] {
  return [
    ...new Set([
      ...index.entries
        .filter((entry) => entry.state === "ready" && entry.blocked !== "undeliverable")
        .map((entry) => entry.workspaceId),
      ...index.batches.map((batch) => batch.workspaceId),
    ]),
  ];
}

const batchesFor = (index: SendIndex, workspaceId: string): SendBatch[] =>
  index.batches.filter((batch) => batch.workspaceId === workspaceId && batch.received !== true);

const unconfirmed = (batch: SendBatch, nowMs: number): boolean =>
  batch.firstOfferedAt !== undefined && nowMs - ms(batch.firstOfferedAt) >= UNCONFIRMED_MS;

/** When a batch is offered next. */
function offerDueMs(batch: SendBatch): number {
  if (batch.lastOfferedAt === undefined) return 0;
  const wait = Math.min(LAST_AGAIN_MS, FIRST_AGAIN_MS * 2 ** Math.max(0, batch.offers - 1));
  return ms(batch.lastOfferedAt) + wait;
}

/** The batches of a recipient offered now: in order, each once those before it had their hour. */
export function dueBatches(index: SendIndex, workspaceId: string, nowMs: number): SendBatch[] {
  const due: SendBatch[] = [];
  for (const batch of batchesFor(index, workspaceId)) {
    if (nowMs >= offerDueMs(batch)) due.push(batch);
    if (!unconfirmed(batch, nowMs)) break;
  }
  return due;
}

/** When a recipient's saved batches are offered next, or null when it has none. */
export function nextOfferMs(index: SendIndex, workspaceId: string, nowMs: number): number | null {
  const times: number[] = [];
  for (const batch of batchesFor(index, workspaceId)) {
    times.push(offerDueMs(batch));
    if (unconfirmed(batch, nowMs)) continue;
    if (batch.firstOfferedAt !== undefined) times.push(ms(batch.firstOfferedAt) + UNCONFIRMED_MS);
    break;
  }
  return times.length === 0 ? null : Math.min(...times);
}

/** The index once `batch` was offered. */
export function offered(index: SendIndex, deliveryId: string, nowMs: number): SendIndex {
  const at = iso(nowMs);
  return {
    ...index,
    batches: index.batches.map((batch) =>
      batch.deliveryId === deliveryId
        ? {
            ...batch,
            firstOfferedAt: batch.firstOfferedAt ?? at,
            lastOfferedAt: at,
            offers: batch.offers + 1,
          }
        : batch,
    ),
  };
}

/** What planning a recipient's next batch works from. */
export interface PlanInput {
  readonly workspaceId: string;
  readonly nowMs: number;
  readonly newId: () => string;
  /** The messages of every entry that is ready, by send ID; one that cannot be read is absent. */
  readonly messages: ReadonlyMap<string, PendingSend>;
  readonly nameOf: (agentId: string) => { readonly from: string; readonly role: string };
  /** Long messages that stand as a file in the recipient's worktree. */
  readonly placed: ReadonlySet<string>;
}

export interface Planned {
  readonly index: SendIndex;
  readonly batches: readonly { readonly deliveryId: string; readonly text: string }[];
}

/** A delivery ID that names sent work, so a receipt is told from every other delivery's. */
export const SEND_DELIVERY = /^dsn_[a-f0-9]{24}$/u;
export function sendDeliveryId(random: string): string {
  return `dsn_${createHash("sha256").update(random).digest("hex").slice(0, 24)}`;
}

function messagesOf(index: SendIndex, input: PlanInput): SendMessage[] {
  return readyFor(index, input.workspaceId).flatMap((entry) => {
    const send = input.messages.get(entry.sendId);
    return send === undefined ? [] : [{ send, entry, ...input.nameOf(send.sentBy) }];
  });
}

/** Saves the next batch of a recipient, when one may be saved and something waits for it. */
export function planned(index: SendIndex, input: PlanInput): Planned {
  const { workspaceId, nowMs } = input;
  const waiting = batchesFor(index, workspaceId);
  if (waiting.some((batch) => !unconfirmed(batch, nowMs))) return { index, batches: [] };
  const messages = messagesOf(index, input);
  const [oldest] = messages;
  if (oldest === undefined) return { index, batches: [] };
  const notes = { newer: 0, unconfirmed: waiting.length > 0 };
  let carried = [oldest];
  let parts: string[] | null = null;
  let files: string[] = [];
  if (fitsWhole(carried)) {
    while (carried.length < messages.length) {
      const more = messages.slice(0, carried.length + 1);
      if (!fitsWhole(more)) break;
      carried = more;
    }
  } else if (input.placed.has(oldest.send.sendId)) {
    carried = [{ ...oldest, text: fileText(oldest.send, longSendPath(oldest.send.sendId)) }];
    files = [oldest.send.sendId];
  } else parts = partTexts(oldest.send.text);
  const newer = messages.length - carried.length;
  const texts =
    parts === null
      ? [deliveryText(carried, { ...notes, newer })]
      : parts.map((text) => deliveryText([{ ...oldest, text }], { ...notes, newer }));
  const newest = carried.at(-1) as SendMessage;
  const saved = texts.map((text, position): { batch: SendBatch; text: string } => ({
    text,
    batch: {
      deliveryId: sendDeliveryId(input.newId()),
      workspaceId,
      members: carried.map((message) => message.send.sendId),
      ...(parts === null ? {} : { part: { index: position + 1, total: texts.length } }),
      ...(files.length === 0 ? {} : { files }),
      from: newest.from,
      ...(newest.send.source === undefined || newest.entry.returnedFrom !== undefined
        ? {}
        : { source: newest.send.source }),
      ...(newest.send.from === undefined ? {} : { relation: newest.send.from.relation }),
      createdAt: iso(nowMs),
      offers: 0,
    },
  }));
  const members = new Set(carried.map((message) => message.send.sendId));
  return {
    index: {
      ...index,
      batches: [...index.batches, ...saved.map((item) => item.batch)],
      entries: index.entries.map((entry) =>
        members.has(entry.sendId) ? { ...entry, state: "offered" as const } : entry,
      ),
    },
    batches: saved.map((item) => ({ deliveryId: item.batch.deliveryId, text: item.text })),
  };
}

const unblocked = (entry: SendEntry): SendEntry => {
  const { blocked: _blocked, blockedAt: _blockedAt, ...rest } = entry;
  return rest;
};

/** The index once a recipient was looked for: what waits for it, and what goes back. */
export function lookedFor(
  before: SendIndex,
  workspaceId: string,
  status: SendRecipient["status"],
  nowMs: number,
): SendIndex {
  const gone = status === "gone";
  const index = gone
    ? dissolved(
        before,
        batchesFor(before, workspaceId).map((batch) => batch.deliveryId),
      )
    : before;
  const entries = index.entries.map((entry): SendEntry => {
    if (entry.workspaceId !== workspaceId) return entry;
    if (status === "ready") return unblocked(entry);
    const blockedAt = entry.blockedAt ?? iso(nowMs);
    if (!gone) return { ...entry, blocked: status, blockedAt };
    if (entry.state !== "ready") return entry;
    const back = entry.source;
    // Back to the conversation it came from, once; with nowhere to go it stays, and shows.
    return back === undefined || back === workspaceId || entry.returnedFrom !== undefined
      ? { ...entry, blocked: "undeliverable", blockedAt }
      : { ...unblocked(entry), workspaceId: back, returnedFrom: workspaceId };
  });
  return { ...index, entries };
}
