// Taking up what a resident process that ended held (Lervo ADE rooms, "Turns that waited",
// section 2): each held delivery's message is read back from the transcript of the session that
// spoke it and held again here. A message no transcript gives back is held as Lervo's line in its
// place, naming its sender and time, and its mention fails as `held_text_unreadable`.
import { envelopeText } from "./room-envelope.js";
import type { HeldStore } from "./room-held.js";
import type { ReadHeldMessage } from "./room-held-text.js";
import { LERVO_SENDER, lervoTurn } from "./room-lervo-turn.js";
import { type HeldFor, type PendingDelivery, reasonOf } from "./room-routing-state.js";
import type { RoomRoutingStore } from "./room-routing-store.js";
import type { HeldUnreadable } from "./room-waited-turns.js";

export interface RestorePorts {
  readonly now: () => number;
  readonly newId: () => string;
  readonly routing: RoomRoutingStore;
  readonly store: HeldStore;
  readonly readHeld: ReadHeldMessage | undefined;
  readonly unreadable: HeldUnreadable | undefined;
  /** A busy session's hold that another process still holds past this is taken up anyway. */
  readonly holdLimitMs: number;
}

const minute = (ms: number) => new Date(ms).toISOString().slice(11, 19);
const target = (held: HeldFor) => ({
  workspaceId: held.workspaceId,
  agentId: held.agentId,
  sessionId: held.sessionId,
});

/** The held turn rebuilt from its sender's message in the speaking session's transcript. */
async function readBack(
  read: ReadHeldMessage | undefined,
  pending: PendingDelivery,
  held: HeldFor,
): Promise<string | null> {
  if (read === undefined || held.digest === undefined || held.fromSessionId === undefined)
    return null;
  const message = await read(held.fromSessionId, held.digest).catch(() => null);
  if (message === null) return null;
  return envelopeText({
    from: pending.from,
    role: held.fromRole ?? "",
    message,
    ...(pending.sentAtMs === undefined ? {} : { sentAtMs: pending.sentAtMs }),
    recent: [],
    reason: held.kind ?? "mention",
  });
}

/** Lervo's line in place of a message no transcript gave back (section 2's wording). */
const lostLine = (from: string, atMs: number) =>
  `Lervo restarted and could not read back ${from}'s message sent at ${minute(atMs)}Z. Ask ${from} for it if you need it.`;

/**
 * Where Lervo's line waits and why, and what it reports, without the lost message's sender
 * fields: a later restart makes the same line again instead of reading a transcript, so the
 * sender's real words never show under Lervo's name and its mention fails once.
 */
function lineHeld(held: HeldFor, holder: string, lostFrom: string, lostAtMs: number): HeldFor {
  return {
    sessionId: held.sessionId,
    workspaceId: held.workspaceId,
    agentId: held.agentId,
    holder,
    reason: reasonOf(held),
    ...(held.loopId === undefined ? {} : { loopId: held.loopId }),
    lostFrom,
    lostAtMs,
  };
}

/** Takes up every held delivery whose holder no longer runs; they go with the next release. */
export async function restoreHeld(ports: RestorePorts): Promise<void> {
  const { routing, store } = ports;
  for (const pending of routing.heldPending()) {
    const held = pending.heldFor!;
    if (store.has(pending.deliveryId)) continue;
    // A process that still runs holds its own, as during an upgrade's overlap; it releases them
    // itself, a busy session's by the hold limit.
    const old = reasonOf(held) === "busy" && ports.now() - pending.atMs >= ports.holdLimitMs;
    if (routing.holderRuns(held.holder) && !old) continue;
    // Lervo's own held line is made again from what it reports; nothing is read or failed again.
    if (pending.from === LERVO_SENDER) {
      const lostFrom = held.lostFrom ?? LERVO_SENDER;
      const lostAtMs = held.lostAtMs ?? pending.atMs;
      const line = lervoTurn({
        ...target(held),
        deliveryId: pending.deliveryId,
        sessionId: held.sessionId ?? "",
        message: lostLine(lostFrom, lostAtMs),
      });
      store.adopt({
        delivery: { ...line, sessionId: held.sessionId },
        heldAtMs: pending.atMs,
        held: lineHeld(held, routing.holder, lostFrom, lostAtMs),
      });
      continue;
    }
    const mine = { ...held, holder: routing.holder };
    const text = await readBack(ports.readHeld, pending, held);
    if (text !== null) {
      const delivery = { ...target(held), deliveryId: pending.deliveryId, text };
      store.adopt({ delivery, heldAtMs: pending.atMs, held: mine });
      continue;
    }
    const sentAtMs = pending.sentAtMs ?? pending.atMs;
    // Only a sender's message, which carries its digest, has a mention that fails here.
    if (held.digest !== undefined) ports.unreadable?.(pending, held);
    routing.take(pending.deliveryId);
    const deliveryId = ports.newId();
    routing.made({ deliveryId, depth: 0, from: LERVO_SENDER });
    const line = lervoTurn({
      ...target(held),
      deliveryId,
      sessionId: held.sessionId ?? "",
      message: lostLine(pending.from, sentAtMs),
    });
    store.adopt({
      delivery: { ...line, sessionId: held.sessionId },
      heldAtMs: pending.atMs,
      held: lineHeld(held, routing.holder, pending.from, sentAtMs),
    });
  }
}
