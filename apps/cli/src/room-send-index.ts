// The rules of sent work (ADR-0698), as changes to the index: what a new send waits for, what
// goes out when, and what leaves the store. Nothing here reads a file or a clock.
import {
  countSend,
  holdDirection,
  isLoop,
  keptDirections,
  LOOP_MS,
  type SelfSend,
  spokeIn,
  startsOver,
} from "./room-send-loops.js";
import type { PendingSend, SendEntry, SendHold, SendIndex } from "./room-send-types.js";

/** The turns of work one sender gives in an hour before its next ones are held. */
export const AGENT_SENDS_PER_HOUR = 24;
/** How long a send waits for the end of its sender's turn before it goes out without it. */
export const QUEUED_MS = 60 * 60 * 1000;
/** What one sender, and the host, may keep; a backstop against a sender that has run away. */
export const SENDER_SENDS = 256;
export const SENDER_BYTES = 64 * 1024 * 1024;
export const HOST_SENDS = 1024;
export const HOST_BYTES = 256 * 1024 * 1024;
const RECEIVED_KEPT = 1024;
const HOUR_MS = 60 * 60 * 1000;
/** How soon something that waits for a turn is looked at again. */
const AGAIN_MS = 5 * 60 * 1000;

const ms = (at: string): number => Date.parse(at);
const iso = (atMs: number): string => new Date(atMs).toISOString();

/** The direction a send counts in, when its sender leads both conversations. */
export function selfSendOf(
  entry: Pick<SendEntry, "sentBy" | "selfFrom" | "workspaceId">,
): SelfSend | null {
  return entry.selfFrom === undefined
    ? null
    : { agentId: entry.sentBy, from: entry.selfFrom, to: entry.workspaceId };
}

/** Whether the store takes `bytes` more from `sentBy`; saved batches count with their messages. */
export function fits(index: SendIndex, sentBy: string, bytes: number): boolean {
  const own = index.entries.filter((entry) => entry.sentBy === sentBy);
  return (
    own.length < SENDER_SENDS &&
    storedBytes(index, own) + bytes <= SENDER_BYTES &&
    index.entries.length < HOST_SENDS &&
    storedBytes(index, index.entries) + bytes <= HOST_BYTES
  );
}

/** The bytes `entries` take on disk: their own files, and the batches that carry them. */
export function storedBytes(index: SendIndex, entries: readonly SendEntry[]): number {
  const ids = new Set(entries.map((entry) => entry.sendId));
  const batches = index.batches.filter((batch) => batch.members.some((id) => ids.has(id)));
  return [...entries, ...batches].reduce((sum, item) => sum + item.bytes, 0);
}

/** Drops what no rule counts any more. */
export function pruned(index: SendIndex, nowMs: number): SendIndex {
  const holding = index.entries.flatMap((entry) => {
    const send = entry.state === "held" ? selfSendOf(entry) : null;
    return send === null ? [] : [send];
  });
  return {
    ...index,
    places: index.places.filter((place) => nowMs - ms(place.at) < HOUR_MS),
    directions: keptDirections(index.directions, holding, nowMs),
    received: index.received.slice(-RECEIVED_KEPT),
  };
}

const placesOf = (index: SendIndex, sentBy: string): number[] =>
  index.places.filter((place) => place.sentBy === sentBy).map((place) => ms(place.at));

/** The turns of work `sentBy` may still give in this hour. */
export function freePlaces(index: SendIndex, sentBy: string): number {
  return Math.max(0, AGENT_SENDS_PER_HOUR - placesOf(index, sentBy).length);
}

/** When the next place of `sentBy` frees, or null when one is free. */
export function nextPlaceMs(index: SendIndex, sentBy: string): number | null {
  const places = placesOf(index, sentBy).sort((a, b) => a - b);
  const freeing = places[places.length - AGENT_SENDS_PER_HOUR];
  return freeing === undefined ? null : freeing + HOUR_MS;
}

const heldBy = (index: SendIndex, sentBy: string, reason: SendHold["reason"]): SendEntry[] =>
  index.entries.filter(
    (entry) => entry.sentBy === sentBy && entry.state === "held" && entry.hold?.reason === reason,
  );

/** The earliest time the `ahead`-th further turn of work of `sentBy` can go out. */
function placeFreeAt(index: SendIndex, sentBy: string, ahead: number, nowMs: number): number {
  const places = placesOf(index, sentBy).sort((a, b) => a - b);
  const freeing = places[places.length + ahead - AGENT_SENDS_PER_HOUR];
  // Work that has not gone out yet takes its place later than now.
  return (freeing ?? nowMs) + HOUR_MS;
}

/** What a new send has to wait for, and the index with that hold counted. */
function holdFor(
  index: SendIndex,
  send: PendingSend,
  nowMs: number,
): { index: SendIndex; hold: SendHold | null } {
  // A newer send never passes an older held one to the same conversation.
  const ahead = index.entries.find(
    (entry) =>
      entry.sentBy === send.sentBy &&
      entry.workspaceId === send.workspaceId &&
      entry.state === "held",
  );
  if (ahead?.hold !== undefined) return { index, hold: ahead.hold };
  const self =
    send.from === undefined
      ? null
      : { agentId: send.sentBy, from: send.from.workspaceId, to: send.workspaceId };
  if (self !== null && isLoop(index.directions, self, nowMs)) {
    const { directions, holds } = holdDirection(index.directions, self);
    return {
      index: { ...index, directions },
      hold: { reason: "loop", notBefore: iso(nowMs + LOOP_MS), holds },
    };
  }
  const waiting = heldBy(index, send.sentBy, "hour");
  // Each message that has no batch yet may become a turn of work of its own.
  const coming = index.entries.filter(
    (entry) =>
      entry.sentBy === send.sentBy && (entry.state === "queued" || entry.state === "ready"),
  ).length;
  if (waiting.length === 0 && coming < freePlaces(index, send.sentBy)) return { index, hold: null };
  const recipients = new Set(waiting.map((entry) => entry.workspaceId)).size;
  return {
    index,
    hold: {
      reason: "hour",
      notBefore: iso(placeFreeAt(index, send.sentBy, coming + recipients, nowMs)),
    },
  };
}

/** Counts a send that goes out in its loop direction. */
function counted(index: SendIndex, entry: SendEntry, nowMs: number): SendIndex {
  const self = selfSendOf(entry);
  if (self === null) return index;
  return {
    ...index,
    directions: countSend(index.directions, self, ms(entry.preparedAt), nowMs),
  };
}

/** Lets loop holds go that someone speaking in `workspaceId` ends. */
function letGo(
  index: SendIndex,
  workspaceId: string,
  agentId: string | null,
  nowMs: number,
): SendIndex {
  const ended = index.entries.filter((entry) => {
    const self = selfSendOf(entry);
    return (
      entry.hold?.reason === "loop" &&
      entry.state === "held" &&
      self !== null &&
      startsOver(self, workspaceId, agentId)
    );
  });
  const cleared = {
    ...index,
    directions: spokeIn(index.directions, workspaceId, agentId),
  };
  return release(cleared, new Set(ended.map((entry) => entry.sendId)), nowMs);
}

/** The owner spoke in a conversation. */
export function ownerSpoke(index: SendIndex, workspaceId: string, nowMs: number): SendIndex {
  return letGo(index, workspaceId, null, nowMs);
}

/** Adds a send: `queued`, or `held` with why. */
export function added(
  before: SendIndex,
  send: PendingSend,
  bytes: number,
  nowMs: number,
): { index: SendIndex; entry: SendEntry } {
  // Another agent's send into a conversation starts the counts that touch it over.
  const spoken = letGo(before, send.workspaceId, send.sentBy, nowMs);
  const { index, hold } = holdFor(spoken, send, nowMs);
  const entry: SendEntry = {
    sendId: send.sendId,
    workspaceId: send.workspaceId,
    sentBy: send.sentBy,
    ...(send.source === undefined ? {} : { source: send.source }),
    ...(send.from === undefined ? {} : { selfFrom: send.from.workspaceId }),
    preparedAt: send.preparedAt,
    bytes,
    ...(hold === null ? { state: "queued" as const } : { state: "held" as const, hold }),
  };
  const next = hold === null ? counted(index, entry, nowMs) : index;
  return { index: { ...next, entries: [...next.entries, entry] }, entry };
}

/** Makes the named sends ready; a held one counts from now and says how long it was held. */
function release(index: SendIndex, sendIds: ReadonlySet<string>, nowMs: number): SendIndex {
  let next = index;
  const entries = index.entries.map((entry) => {
    if (!sendIds.has(entry.sendId)) return entry;
    if (entry.state === "queued") return { ...entry, state: "ready" as const };
    const { hold, ...rest } = entry;
    if (entry.state !== "held" || hold === undefined) return entry;
    next = counted(next, entry, nowMs);
    return {
      ...rest,
      state: "ready" as const,
      heldUntil: iso(nowMs),
      heldAs: {
        reason: hold.reason,
        ...(hold.holds === undefined ? {} : { holds: hold.holds }),
      },
    };
  });
  return { ...next, entries };
}

/** Releases what the end of a turn of `agentId` in `workspaceId` hands out. */
export function turnEnded(
  index: SendIndex,
  turn: { readonly agentId: string; readonly workspaceId: string },
  nowMs: number,
): SendIndex {
  const ids = index.entries
    .filter(
      (entry) =>
        entry.state === "queued" &&
        entry.sentBy === turn.agentId &&
        (entry.source === undefined || entry.source === turn.workspaceId),
    )
    .map((entry) => entry.sendId);
  return ids.length === 0 ? index : release(index, new Set(ids), nowMs);
}

/**
 * Releases what time alone lets go: holds that ended, and sends whose turn's end was not seen.
 * While the sender's turn runs, its end will be seen, so its sends keep waiting for it.
 */
export function dueReleased(
  index: SendIndex,
  nowMs: number,
  running: (entry: SendEntry) => boolean,
): SendIndex {
  const due = index.entries
    .filter(
      (entry) =>
        (entry.state === "queued" &&
          nowMs - ms(entry.preparedAt) >= QUEUED_MS &&
          !running(entry)) ||
        (entry.state === "held" && entry.hold !== undefined && nowMs >= ms(entry.hold.notBefore)),
    )
    .map((entry) => entry.sendId);
  return due.length === 0 ? index : release(index, new Set(due), nowMs);
}

/** When something next goes out by time alone, or null when nothing waits for time. */
export function nextDueMs(index: SendIndex, nowMs: number): number | null {
  const times = index.entries.flatMap((entry) =>
    entry.state === "queued"
      ? [ms(entry.preparedAt) + QUEUED_MS]
      : entry.state === "held" && entry.hold !== undefined
        ? [ms(entry.hold.notBefore)]
        : [],
  );
  // A send past its time waits for its sender's turn, which is looked at again in a while.
  return times.length === 0
    ? null
    : Math.min(...times.map((time) => (time > nowMs ? time : nowMs + AGAIN_MS)));
}

/**
 * The batches that `digests` prove, one for each repeat: the oldest with that text that an answer
 * carried, first among those the session host asked for. A repeat whose conversation is not known
 * proves nothing while batches of several conversations have its text.
 */
export function repeatedBatches(
  index: SendIndex,
  workspaceId: string | null,
  digests: readonly string[],
): string[] {
  const proved: string[] = [];
  for (const digest of digests) {
    const open = index.batches.filter(
      (batch) =>
        batch.digest === digest &&
        batch.received !== true &&
        (batch.offers > 0 || batch.sentAt !== undefined) &&
        (workspaceId === null || batch.workspaceId === workspaceId) &&
        !proved.includes(batch.deliveryId),
    );
    if (new Set(open.map((batch) => batch.workspaceId)).size > 1) continue;
    const one = open.find((batch) => batch.sentAt !== undefined) ?? open[0];
    if (one !== undefined) proved.push(one.deliveryId);
  }
  return proved;
}

/**
 * The provider has a delivery. Its messages leave the store, or, for a part of a split message,
 * once every part was received. Answers the messages that left and the deliveries that ended.
 */
export function deliveryReceived(
  index: SendIndex,
  deliveryId: string,
): { index: SendIndex; gone: string[]; ended: string[] } {
  const batch = index.batches.find((candidate) => candidate.deliveryId === deliveryId);
  if (batch === undefined) return { index, gone: [], ended: [] };
  const batches = index.batches.map((candidate) =>
    candidate === batch ? { ...candidate, received: true as const } : candidate,
  );
  const shared = batches.filter((candidate) =>
    candidate.members.some((member) => batch.members.includes(member)),
  );
  if (shared.some((candidate) => candidate.received !== true))
    return { index: { ...index, batches }, gone: [], ended: [] };
  const gone = [...batch.members];
  return {
    index: {
      ...index,
      batches: batches.filter((candidate) => !shared.includes(candidate)),
      entries: index.entries.filter((entry) => !gone.includes(entry.sendId)),
      received: [...index.received, ...gone].slice(-RECEIVED_KEPT),
    },
    gone,
    ended: shared.map((candidate) => candidate.deliveryId),
  };
}

/**
 * Takes batches apart whose recipient is gone or whose text has to change; members wait again. A
 * batch no answer carried gives its places back.
 */
export function dissolved(index: SendIndex, deliveryIds: readonly string[]): SendIndex {
  const members = new Set(
    index.batches
      .filter((batch) => deliveryIds.includes(batch.deliveryId))
      .flatMap((batch) => batch.members),
  );
  const apart = index.batches.filter((batch) => batch.members.some((id) => members.has(id)));
  const unused = new Set(
    apart
      .filter((batch) => batch.offers === 0 && batch.sentAt === undefined)
      .map((batch) => batch.deliveryId),
  );
  return {
    ...index,
    batches: index.batches.filter((batch) => !apart.includes(batch)),
    places: index.places.filter(
      (place) => place.deliveryId === undefined || !unused.has(place.deliveryId),
    ),
    entries: index.entries.map((entry) =>
      members.has(entry.sendId) ? { ...entry, state: "ready" as const } : entry,
    ),
  };
}

/** The sender's conversation shows the lines of these sends. */
export function told(index: SendIndex, sendIds: readonly string[]): SendIndex {
  return {
    ...index,
    entries: index.entries.map((entry) =>
      sendIds.includes(entry.sendId) ? { ...entry, told: true as const } : entry,
    ),
  };
}
