// What attention shows of work agents send between conversations (ADR-0698): what waits longer
// than it should, what has nowhere to go, and files that could not be read. It reads the index
// and file names, never a message.
import { readdir, stat } from "node:fs/promises";
import { resolve } from "node:path";

import type {
  RoomSendsHeldAttentionItemV1,
  RoomSendsUnreadableAttentionItemV1,
  RoomSendUndeliverableAttentionItemV1,
} from "@lervo/application-contract";

import { readUnreadableRouting } from "./room-routing-unreadable.js";
import { olderSendsPath } from "./room-send-import.js";
import {
  HOST_BYTES,
  HOST_SENDS,
  QUEUED_MS,
  SENDER_BYTES,
  SENDER_SENDS,
  storedBytes,
} from "./room-send-index.js";
import { UNCONFIRMED_MS } from "./room-send-plan.js";
import { readSendIndex, sendIndexPath } from "./room-send-store.js";
import type { SendEntry, SendIndex } from "./room-send-types.js";

/** How long past its time a send may be before it shows as overdue. */
const OVERDUE_MS = 5 * 60 * 1000;
const ITEMS_KEPT = 16;
const UNREADABLE_SEND = /^snd_[a-f0-9]{24}\.json\.unreadable$/u;

export type RoomSendsAttentionItem =
  | RoomSendsHeldAttentionItemV1
  | RoomSendsUnreadableAttentionItemV1
  | RoomSendUndeliverableAttentionItemV1;

type Held = Pick<
  RoomSendsHeldAttentionItemV1,
  "reason" | "workspaceId" | "fromWorkspaceId" | "agentId" | "waiting" | "holds" | "since"
>;

const INSTRUCTION: Record<Held["reason"], string> = {
  loop: "Two conversations of one agent keep answering each other, so Lervo holds each further message for an hour. Nothing is lost. End the exchange there when it brings nothing new.",
  overdue:
    "Its time came, and it has not reached its session: nothing carried it yet, or the session host has not asked for it. Lervo keeps it and goes on trying.",
  unconfirmed:
    "Lervo offered it, and the provider has not shown that it has it. Lervo keeps it and offers it again each hour.",
  paused:
    "Its recipient is paused, or Lervo cannot find it now. Lervo looks again and keeps the work.",
  store_full:
    "Half of what Lervo keeps of sent work is used. Past the bound, that sender's next send fails visibly.",
};

function held(value: Held): RoomSendsHeldAttentionItemV1 {
  const key = [value.reason, value.fromWorkspaceId, value.workspaceId, value.agentId]
    .filter((part) => part !== null)
    .join("_");
  return {
    schemaVersion: 1,
    kind: "room_sends_held",
    itemId: `room_sends_held_${key}`,
    state: "lervo_debt",
    actionOwner: "host resident",
    requiresUserAction: false,
    blocking: false,
    instruction: INSTRUCTION[value.reason],
    ...value,
  };
}

/** The entries grouped by `keyOf`, each group with its oldest time. */
function grouped<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  timeOf: (item: T) => string,
): { first: T; waiting: number; since: string }[] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups.values()].map((group) => ({
    first: group[0] as T,
    waiting: group.length,
    since: group.map(timeOf).sort()[0] as string,
  }));
}

const NONE = { fromWorkspaceId: null, agentId: null, holds: null };

/** When an entry should have gone out; for one that a delivery carried, when it should be there. */
function dueAt(entry: SendEntry, index: SendIndex): number {
  if (entry.state === "held" && entry.hold !== undefined) return Date.parse(entry.hold.notBefore);
  if (entry.state === "offered") {
    const batch = index.batches.find((candidate) => candidate.members.includes(entry.sendId));
    if (batch?.sentAt !== undefined) return Number.POSITIVE_INFINITY;
    // An answer carried it, and the session host has an hour to ask for it.
    if (batch?.firstOfferedAt !== undefined)
      return Date.parse(batch.firstOfferedAt) + UNCONFIRMED_MS;
    return Date.parse(batch?.createdAt ?? entry.preparedAt);
  }
  return entry.state === "ready" && entry.heldUntil !== undefined
    ? Date.parse(entry.heldUntil)
    : Date.parse(entry.preparedAt) + QUEUED_MS;
}

function storeItems(index: SendIndex, nowMs: number): Held[] {
  const size = (entries: readonly SendEntry[]) => storedBytes(index, entries);
  const half = (entries: readonly SendEntry[], count: number, bytes: number) =>
    entries.length * 2 >= count || size(entries) * 2 >= bytes;
  const full = (agentId: string | null, entries: readonly SendEntry[]): Held => ({
    ...NONE,
    reason: "store_full",
    workspaceId: null,
    agentId,
    waiting: entries.length,
    since: entries.map((entry) => entry.preparedAt).sort()[0] ?? new Date(nowMs).toISOString(),
  });
  const senders = [...new Set(index.entries.map((entry) => entry.sentBy))];
  return [
    ...(half(index.entries, HOST_SENDS, HOST_BYTES) ? [full(null, index.entries)] : []),
    ...senders.flatMap((agentId) => {
      const own = index.entries.filter((entry) => entry.sentBy === agentId);
      return half(own, SENDER_SENDS, SENDER_BYTES) ? [full(agentId, own)] : [];
    }),
  ];
}

/** What the index shows at `now`. */
export function sendIndexItems(
  index: SendIndex,
  now: Date,
): (RoomSendsHeldAttentionItemV1 | RoomSendUndeliverableAttentionItemV1)[] {
  const nowMs = now.getTime();
  const at = (entry: SendEntry) => entry.blockedAt ?? entry.preparedAt;
  const loops = grouped(
    index.entries.filter((entry) => entry.state === "held" && entry.hold?.reason === "loop"),
    (entry) => `${entry.sentBy} ${entry.selfFrom} ${entry.workspaceId}`,
    (entry) => entry.preparedAt,
  ).map(({ first, waiting, since }): Held => ({
    reason: "loop",
    workspaceId: first.workspaceId,
    fromWorkspaceId: first.selfFrom ?? null,
    agentId: first.sentBy,
    waiting,
    holds: first.hold?.holds ?? 1,
    since,
  }));
  const paused = grouped(
    index.entries.filter((entry) => entry.blocked === "paused" || entry.blocked === "unknown"),
    (entry) => entry.workspaceId,
    at,
  ).map(({ first, waiting, since }): Held => ({
    ...NONE,
    reason: "paused",
    workspaceId: first.workspaceId,
    waiting,
    since,
  }));
  const unconfirmed = grouped(
    index.batches.filter(
      (batch) =>
        batch.received !== true &&
        batch.sentAt !== undefined &&
        nowMs - Date.parse(batch.sentAt) >= UNCONFIRMED_MS,
    ),
    (batch) => batch.workspaceId,
    (batch) => batch.sentAt as string,
  ).map(({ first, waiting, since }): Held => ({
    ...NONE,
    reason: "unconfirmed",
    workspaceId: first.workspaceId,
    waiting,
    since,
  }));
  const slow = new Set(unconfirmed.map((item) => item.workspaceId));
  const overdue = grouped(
    index.entries.filter(
      (entry) =>
        entry.blocked === undefined &&
        !slow.has(entry.workspaceId) &&
        nowMs - dueAt(entry, index) >= OVERDUE_MS,
    ),
    (entry) => entry.workspaceId,
    (entry) => new Date(dueAt(entry, index)).toISOString(),
  ).map(({ first, waiting, since }): Held => ({
    ...NONE,
    reason: "overdue",
    workspaceId: first.workspaceId,
    waiting,
    since,
  }));
  const nowhere = grouped(
    index.entries.filter((entry) => entry.blocked === "undeliverable"),
    (entry) => `${entry.sentBy} ${entry.workspaceId}`,
    at,
  ).map(({ first, waiting, since }): RoomSendUndeliverableAttentionItemV1 => ({
    schemaVersion: 1,
    kind: "room_send_undeliverable",
    itemId: `room_send_undeliverable_${first.sentBy}_${first.workspaceId}`,
    state: "lervo_debt",
    workspaceId: first.workspaceId,
    agentId: first.sentBy,
    waiting,
    since,
    actionOwner: "host resident",
    requiresUserAction: false,
    blocking: false,
    instruction:
      "No agent can receive this work, and the conversation it came from is gone too. Lervo keeps it; its sender can send it again to another conversation.",
  }));
  return [
    ...[...loops, ...paused, ...unconfirmed, ...overdue, ...storeItems(index, nowMs)].map(held),
    ...nowhere,
  ].slice(0, ITEMS_KEPT);
}

function unreadable(
  path: string,
  name: string,
  since: string,
  ageSeconds: number,
): RoomSendsUnreadableAttentionItemV1 {
  return {
    schemaVersion: 1,
    kind: "room_sends_unreadable",
    itemId: `room_sends_unreadable_${name}`,
    state: "action_required",
    path,
    since,
    ageSeconds,
    actionOwner: "user",
    requiresUserAction: true,
    blocking: false,
    instruction: `Lervo could not read a file of work one conversation sent to another, and set it aside at ${path}. Work in it may not have been delivered; ask its sender to send it again. Remove the file once you have looked.`,
  };
}

async function unreadableMessages(
  directory: string,
  now: Date,
): Promise<RoomSendsUnreadableAttentionItemV1[]> {
  const names = (await readdir(directory).catch(() => [])).filter((name) =>
    UNREADABLE_SEND.test(name),
  );
  const items: RoomSendsUnreadableAttentionItemV1[] = [];
  for (const name of names.slice(0, ITEMS_KEPT)) {
    const path = resolve(directory, name);
    const status = await stat(path).catch(() => null);
    if (status === null) continue;
    const ageSeconds = Math.max(0, Math.floor((now.getTime() - status.ctimeMs) / 1000));
    items.push(unreadable(path, name, status.ctime.toISOString(), ageSeconds));
  }
  return items;
}

/** The attention of this host's sent work. */
export async function readRoomSendsAttention(
  directory: string,
  now: Date,
): Promise<RoomSendsAttentionItem[]> {
  const index = await readSendIndex(directory);
  const aside = [
    ...(await readUnreadableRouting(sendIndexPath(directory), now)).map((file) => ({
      ...file,
      name: `index_${file.name}`,
    })),
    ...(await readUnreadableRouting(olderSendsPath(directory), now)).map((file) => ({
      ...file,
      name: `older_${file.name}`,
    })),
  ];
  return [
    ...(index === null ? [] : sendIndexItems(index, now)),
    ...aside.map((file) => unreadable(file.path, file.name, file.since, file.ageSeconds)),
    ...(await unreadableMessages(directory, now)),
  ];
}

/** Whose step an item is: sent work goes out by itself; only a file set aside is the owner's. */
export function roomSendsStep(item: RoomSendsAttentionItem) {
  return item.kind === "room_sends_unreadable"
    ? {
        actor: "owner",
        consequence: "owner_host_file",
        waitingSince: item.since,
        recommendation: `Remove ${item.path} once you have looked`,
      }
    : {
        actor: "room resident",
        consequence: null,
        waitingSince: item.since,
        recommendation: "Keep the work and offer it again",
      };
}
