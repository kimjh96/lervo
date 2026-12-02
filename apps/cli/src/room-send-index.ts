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

/** Whether the store takes `bytes` more from `sentBy`. */
export function fits(index: SendIndex, sentBy: string, bytes: number): boolean {
  const size = (entries: readonly SendEntry[]) =>
    entries.reduce((sum, entry) => sum + entry.bytes, 0);
  const own = index.entries.filter((entry) => entry.sentBy === sentBy);
  return (
    own.length < SENDER_SENDS &&
    size(own) + bytes <= SENDER_BYTES &&
    index.entries.length < HOST_SENDS &&
    size(index.entries) + bytes <= HOST_BYTES
  );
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

const heldBy = (index: SendIndex, sentBy: string, reason: SendHold["reason"]): SendEntry[] =>
  index.entries.filter(
    (entry) => entry.sentBy === sentBy && entry.state === "held" && entry.hold?.reason === reason,
  );

/** When the place frees that a send behind `ahead` held ones takes. */
function placeFreeAt(index: SendIndex, sentBy: string, ahead: number, nowMs: number): number {
  const places = placesOf(index, sentBy).sort((a, b) => a - b);
  const over = places.length - AGENT_SENDS_PER_HOUR;
  const freeing = places[Math.min(Math.max(0, over + ahead), places.length - 1)];
  return freeing === undefined ? nowMs : freeing + HOUR_MS;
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
  if (waiting.length === 0 && placesOf(index, send.sentBy).length < AGENT_SENDS_PER_HOUR)
    return { index, hold: null };
  const recipients = new Set(waiting.map((entry) => entry.workspaceId)).size;
  return {
    index,
    hold: {
      reason: "hour",
      notBefore: iso(placeFreeAt(index, send.sentBy, recipients, nowMs)),
    },
  };
}

/** Counts a send that goes out: its loop direction, and a place when it takes one. */
function counted(index: SendIndex, entry: SendEntry, nowMs: number, place: boolean): SendIndex {
  const self = selfSendOf(entry);
  return {
    ...index,
    places: place ? [...index.places, { sentBy: entry.sentBy, at: iso(nowMs) }] : index.places,
    directions:
      self === null
        ? index.directions
        : countSend(index.directions, self, ms(entry.preparedAt), nowMs),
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
  const next = hold === null ? counted(index, entry, nowMs, true) : index;
  return { index: { ...next, entries: [...next.entries, entry] }, entry };
}

/** Makes the named sends ready; a held one counts from now and says how long it was held. */
function release(index: SendIndex, sendIds: ReadonlySet<string>, nowMs: number): SendIndex {
  let next = index;
  const placed = new Set<string>();
  const entries = index.entries.map((entry) => {
    if (!sendIds.has(entry.sendId)) return entry;
    if (entry.state === "queued") return { ...entry, state: "ready" as const };
    const { hold, ...rest } = entry;
    if (entry.state !== "held" || hold === undefined) return entry;
    // Everything one sender has held for one recipient goes out together, for one place.
    const key = `${entry.sentBy}\u0000${entry.workspaceId}`;
    next = counted(next, entry, nowMs, !placed.has(key));
    placed.add(key);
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

/** Releases what time alone lets go: holds that ended, and sends whose turn's end was not seen. */
export function dueReleased(before: SendIndex, nowMs: number): SendIndex {
  const timed = before.entries
    .filter(
      (entry) =>
        (entry.state === "queued" && nowMs - ms(entry.preparedAt) >= QUEUED_MS) ||
        (entry.state === "held" &&
          entry.hold?.reason === "loop" &&
          nowMs >= ms(entry.hold.notBefore)),
    )
    .map((entry) => entry.sendId);
  let index = timed.length === 0 ? before : release(before, new Set(timed), nowMs);
  const senders = new Set(
    index.entries
      .filter((entry) => entry.state === "held" && entry.hold?.reason === "hour")
      .map((entry) => entry.sentBy),
  );
  for (const sentBy of senders) {
    // Oldest first, as many as places are free.
    for (;;) {
      const [oldest] = heldBy(index, sentBy, "hour");
      const free = AGENT_SENDS_PER_HOUR - placesOf(pruned(index, nowMs), sentBy).length;
      if (oldest === undefined || free <= 0) break;
      const together = heldBy(index, sentBy, "hour")
        .filter((entry) => entry.workspaceId === oldest.workspaceId)
        .map((entry) => entry.sendId);
      index = release(index, new Set(together), nowMs);
    }
  }
  return index;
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
  return times.length === 0 ? null : Math.max(nowMs, Math.min(...times));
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

/** Takes batches apart whose recipient is gone or whose text has to change; members wait again. */
export function dissolved(index: SendIndex, deliveryIds: readonly string[]): SendIndex {
  const apart = index.batches.filter((batch) => deliveryIds.includes(batch.deliveryId));
  const members = new Set(apart.flatMap((batch) => batch.members));
  return {
    ...index,
    batches: index.batches.filter((batch) => !batch.members.some((id) => members.has(id))),
    entries: index.entries.map((entry) =>
      members.has(entry.sendId) ? { ...entry, state: "ready" as const } : entry,
    ),
  };
}
