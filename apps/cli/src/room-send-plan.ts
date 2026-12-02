// What the store offers one recipient now (ADR-0698): the batch it saves next, and the saved
// batches that are due again. It decides from what it is given and changes only the index.
import { createHash } from "node:crypto";

import { deliveryDigest } from "./room-envelope.js";
import { dissolved, freePlaces } from "./room-send-index.js";
import {
  deliveryText,
  fileText,
  fitsWhole,
  partTexts,
  type SendMessage,
} from "./room-send-text.js";
import type { PendingSend, SendBatch, SendEntry, SendIndex } from "./room-send-types.js";
import type { SendRecipient } from "./room-send-recipient.js";
import { type LongPlace, longSendPath } from "./room-send-long.js";

/** This long after the first offer of a batch without a receipt, the next one goes too. */
export const UNCONFIRMED_MS = 60 * 60 * 1000;
const FIRST_AGAIN_MS = 5 * 60 * 1000;
const LAST_AGAIN_MS = 60 * 60 * 1000;

const ms = (at: string): number => Date.parse(at);
const iso = (atMs: number): string => new Date(atMs).toISOString();

const unblocked = (entry: SendEntry): SendEntry => {
  const { blocked: _blocked, blockedAt: _blockedAt, ...rest } = entry;
  return rest;
};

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

/** An answer carried the batch, or the session host asked for it, which shows that one did. */
export const wasCarried = (batch: SendBatch): boolean =>
  batch.offers > 0 || batch.sentAt !== undefined;

/** An hour passed since its first offer, whether or not the session host ever asked for it. */
function hadItsHour(batch: SendBatch, nowMs: number): boolean {
  const since = batch.firstOfferedAt ?? batch.sentAt;
  return since !== undefined && nowMs - ms(since) >= UNCONFIRMED_MS;
}

/** Batches no answer carried, with every part of their message also uncarried. */
export function unoffered(index: SendIndex, workspaceId: string): string[] {
  const carried = new Set(index.batches.filter(wasCarried).flatMap((batch) => batch.members));
  return batchesFor(index, workspaceId)
    .filter((batch) => !wasCarried(batch) && !batch.members.some((id) => carried.has(id)))
    .map((batch) => batch.deliveryId);
}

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
    if (!hadItsHour(batch, nowMs)) break;
  }
  return due;
}

/** When a recipient's saved batches are offered again by time alone, or null when none is. */
export function nextOfferMs(index: SendIndex, workspaceId: string, nowMs: number): number | null {
  const times: number[] = [];
  for (const batch of batchesFor(index, workspaceId)) {
    times.push(offerDueMs(batch));
    if (hadItsHour(batch, nowMs)) continue;
    const since = batch.firstOfferedAt ?? batch.sentAt;
    if (since !== undefined) times.push(ms(since) + UNCONFIRMED_MS);
    break;
  }
  // What is due already waits for an answer to carry it, which no timer brings.
  const later = times.filter((time) => time > nowMs);
  return later.length === 0 ? null : Math.min(...later);
}

/** The index once an answer carried batches. */
export function offered(
  index: SendIndex,
  deliveryIds: readonly string[],
  nowMs: number,
): SendIndex {
  const at = iso(nowMs);
  return {
    ...index,
    batches: index.batches.map((batch) =>
      deliveryIds.includes(batch.deliveryId)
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

/** The index once the session host asked for a batch's bytes. */
export function written(index: SendIndex, deliveryId: string, nowMs: number): SendIndex {
  return {
    ...index,
    batches: index.batches.map((batch) =>
      batch.deliveryId === deliveryId ? { ...batch, sentAt: batch.sentAt ?? iso(nowMs) } : batch,
    ),
  };
}

/** What planning a recipient's next batch works from. */
export interface PlanInput {
  readonly workspaceId: string;
  readonly nowMs: number;
  readonly newId: () => string;
  /** The messages of every entry that is ready, by send ID. */
  readonly messages: ReadonlyMap<string, PendingSend>;
  readonly nameOf: (agentId: string) => { readonly from: string; readonly role: string };
  /** Where each long message stands; one that is absent was not looked at. */
  readonly placed: ReadonlyMap<string, LongPlace>;
  /** Senders whose oldest message cannot be read now; their newer work must not pass it. */
  readonly waiting: ReadonlySet<string>;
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

/** What one batch carries: its messages, and its text or, for a split message, its parts'. */
interface Content {
  readonly carried: readonly SendMessage[];
  readonly texts: readonly string[];
  readonly files: readonly string[];
}

/** The oldest messages that fit one delivery whole, or the oldest alone as a file or in parts. */
function contentOf(
  messages: readonly [SendMessage, ...SendMessage[]],
  unconfirmedBefore: boolean,
  { placed, nowMs }: Pick<PlanInput, "placed" | "nowMs">,
): Content | null {
  const [oldest] = messages;
  const notes = (count: number) => ({
    newer: messages.length - count,
    unconfirmed: unconfirmedBefore,
  });
  if (fitsWhole([oldest])) {
    let count = 1;
    while (count < messages.length && fitsWhole(messages.slice(0, count + 1))) count += 1;
    const carried = messages.slice(0, count);
    return { carried, texts: [deliveryText(carried, notes(count))], files: [] };
  }
  const { sendId } = oldest.send;
  const place = placed.get(sendId);
  if (place === "placed") {
    const named = { ...oldest, text: fileText(oldest.send, longSendPath(sendId)) };
    if (fitsWhole([named]))
      return { carried: [oldest], texts: [deliveryText([named], notes(1))], files: [sendId] };
  }
  // Whether a file can stand there is not known. After an hour it is split: no answer ever carried
  // it, so nothing arrives twice.
  const { unsureAt } = oldest.entry;
  if (place === "unsure" && (unsureAt === undefined || nowMs - ms(unsureAt) < UNCONFIRMED_MS))
    return null;
  return { carried: [oldest], texts: partTexts(oldest, notes(1)), files: [] };
}

/** Marks why ready messages have no batch, and clears what no longer holds. */
function blockedAs(
  index: SendIndex,
  workspaceId: string,
  block: "busy" | "place",
  which: (entry: SendEntry) => boolean,
  nowMs: number,
): SendIndex {
  return {
    ...index,
    entries: index.entries.map((entry): SendEntry => {
      if (entry.workspaceId !== workspaceId || entry.state !== "ready") return entry;
      if (which(entry))
        return entry.blocked === block
          ? entry
          : { ...entry, blocked: block, blockedAt: iso(nowMs) };
      return entry.blocked === block ? unblocked(entry) : entry;
    }),
  };
}

/** The recipient's turn runs, so what is ready waits for its end in one batch. */
export function waitsForTurn(
  index: SendIndex,
  workspaceId: string,
  busy: boolean,
  nowMs: number,
): SendIndex {
  return blockedAs(index, workspaceId, "busy", () => busy, nowMs);
}

/** Notes since when it is not known whether a long message's file can stand, or that it is known. */
export function notedUnsure(
  index: SendIndex,
  placed: PlanInput["placed"],
  nowMs: number,
): SendIndex {
  return {
    ...index,
    entries: index.entries.map((entry): SendEntry => {
      const place = placed.get(entry.sendId);
      if (place === "unsure") return { ...entry, unsureAt: entry.unsureAt ?? iso(nowMs) };
      if (place === undefined || entry.unsureAt === undefined) return entry;
      const { unsureAt: _unsureAt, ...known } = entry;
      return known;
    }),
  };
}

/**
 * The batch that may be saved now: the oldest messages, without the senders that have to wait. A
 * sender waits whole, so its newer work never passes its older, and it delays no one else.
 */
function nextContent(
  index: SendIndex,
  input: PlanInput,
  unconfirmedBefore: boolean,
): { readonly content: Content | null; readonly short: ReadonlySet<string> } {
  const all = messagesOf(index, input);
  const short = new Set<string>();
  const waiting = new Set(input.waiting);
  for (;;) {
    const [oldest, ...others] = all.filter(
      ({ send }) => !waiting.has(send.sentBy) && !short.has(send.sentBy),
    );
    if (oldest === undefined) return { content: null, short };
    const content = contentOf([oldest, ...others], unconfirmedBefore, input);
    if (content === null) {
      waiting.add(oldest.send.sentBy);
      continue;
    }
    const lacking = content.carried
      .map(({ send }) => send.sentBy)
      .filter((sentBy) => freePlaces(index, sentBy) < content.texts.length);
    if (lacking.length === 0) return { content, short };
    for (const sentBy of lacking) short.add(sentBy);
  }
}

/**
 * Saves the next batch of a recipient, when one may be saved and something waits for it. Each
 * delivery takes one place of each sender in it.
 */
export function planned(before: SendIndex, input: PlanInput): Planned {
  const { workspaceId, nowMs } = input;
  const earlier = batchesFor(before, workspaceId);
  if (earlier.some((batch) => !hadItsHour(batch, nowMs))) return { index: before, batches: [] };
  const { content, short } = nextContent(before, input, earlier.length > 0);
  const index = blockedAs(before, workspaceId, "place", (entry) => short.has(entry.sentBy), nowMs);
  if (content === null) return { index, batches: [] };
  const { carried, texts, files } = content;
  const newest = carried.at(-1) as SendMessage;
  const senders = [...new Set(carried.map((message) => message.send.sentBy))];
  const saved = texts.map((text, position): { batch: SendBatch; text: string } => ({
    text,
    batch: {
      deliveryId: sendDeliveryId(input.newId()),
      workspaceId,
      members: carried.map((message) => message.send.sendId),
      ...(texts.length === 1 ? {} : { part: { index: position + 1, total: texts.length } }),
      ...(files.length === 0 ? {} : { files }),
      from: newest.from,
      ...(newest.send.source === undefined || newest.entry.returnedFrom !== undefined
        ? {}
        : { source: newest.send.source }),
      ...(newest.send.from === undefined ? {} : { relation: newest.send.from.relation }),
      digest: deliveryDigest(text),
      bytes: Buffer.byteLength(JSON.stringify({ text })),
      createdAt: iso(nowMs),
      offers: 0,
    },
  }));
  const members = new Set(carried.map((message) => message.send.sendId));
  return {
    index: {
      ...index,
      batches: [...index.batches, ...saved.map((item) => item.batch)],
      places: [
        ...index.places,
        ...saved.flatMap(({ batch }) =>
          senders.map((sentBy) => ({ sentBy, at: iso(nowMs), deliveryId: batch.deliveryId })),
        ),
      ],
      entries: index.entries.map((entry) =>
        members.has(entry.sendId) ? { ...unblocked(entry), state: "offered" as const } : entry,
      ),
    },
    batches: saved.map((item) => ({ deliveryId: item.batch.deliveryId, text: item.text })),
  };
}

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
    if (status === "ready")
      return entry.blocked === "busy" || entry.blocked === "place" ? entry : unblocked(entry);
    const known = entry.blocked === "busy" || entry.blocked === "place";
    const blockedAt = known ? iso(nowMs) : (entry.blockedAt ?? iso(nowMs));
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
