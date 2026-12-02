// Builds the one turn a busy session's held deliveries become (Lervo ADE rooms, "Turns that
// waited, and anchors that moved"): each delivered turn read back into its sender and message,
// newest first, with the marks its anchors earn and the current state of what they name.
import { type AnchorState, anchorKey } from "@lervo/repository-knowledge";

import { readEnvelope, type RoomTurn } from "./room-envelope.js";
import type { HeldDelivery } from "./room-held.js";
import { anchorMark, stateLine, uncheckedLine } from "./room-waited-marks.js";
import { type WaitedBatch, waitedText, type WaitedMessage } from "./room-waited.js";

/** Checks the anchors each message names: one list of states per message, in the same order. */
export type CheckWaitedAnchors = (messages: readonly string[]) => Promise<AnchorState[][]>;

const FIRST_LINE = /^\[Lervo room\] (From|Answer from) (.+) \((.+)\):$/u;

/** A held delivery's message, or null for a turn that is no delivered turn of a sender. */
export function heldMessage(held: HeldDelivery): Omit<WaitedMessage, "marks" | "followed"> | null {
  const { text, workspaceId } = held.delivery;
  const first = FIRST_LINE.exec(text.slice(0, Math.max(0, text.indexOf("\n"))));
  const read = readEnvelope(text);
  if (first === null || read === null) return null;
  return {
    from: first[2] as string,
    role: first[3] as string,
    answer: first[1] === "Answer from",
    message: read.message,
    sentAtMs: held.sentAtMs ?? held.heldAtMs,
    ...(held.sentAtMs === undefined ? { timeIsHeld: true as const } : {}),
    // A turn that crossed names the conversation it came from; any other came from here.
    conversation: read.origin?.workspaceId ?? workspaceId,
  };
}

/** What a batch says, and the deliveries it carries, newest first. */
export interface WaitedBuilt {
  readonly text: string;
  readonly members: readonly string[];
}

/**
 * The batch of `held` (oldest first), with `states` from the anchor check (one list per held
 * delivery, in the same order) and the conversation's `recent` turns. Recall ends before the
 * batch: turns whose words are a batched message are left out.
 */
export function buildWaited(
  held: readonly HeldDelivery[],
  states: readonly (readonly AnchorState[])[],
  recent: readonly RoomTurn[],
  checkedAtMs: number,
  early: boolean,
  options: {
    readonly checkFailed?: boolean;
    /** The exchange held every message, so the count line names why. */
    readonly held?: WaitedBatch["held"];
    /** The older held messages past the recipient's bound, which the batch only counts. */
    readonly counted?: WaitedBatch["counted"];
    /** The titles of the conversations the messages came from; one without shows its ID. */
    readonly titles?: ReadonlyMap<string, string>;
  } = {},
): WaitedBuilt {
  const read = held.map((item, index) => ({
    item,
    states: states[index] ?? [],
    message: heldMessage(item),
  }));
  // By when each was sent: one routed late, as after a restart, is no newer for being held last.
  const sentAt = (entry: (typeof read)[number]) => entry.item.sentAtMs ?? entry.item.heldAtMs;
  const newestFirst = read
    .filter((entry) => entry.message !== null)
    .toReversed()
    .toSorted((left, right) => sentAt(right) - sentAt(left));
  const seen = new Set<string>();
  const messages: WaitedMessage[] = newestFirst.map((entry) => {
    const message = entry.message as Omit<WaitedMessage, "marks" | "followed">;
    const key = `${message.from}\u0000${message.conversation}`;
    const followed = seen.has(key);
    seen.add(key);
    const marks = [
      // What the exchange held, not a running turn, says how long it waited.
      ...((entry.item.held?.reason ?? "busy") === "busy"
        ? []
        : [`Held ${Math.max(0, Math.round((checkedAtMs - entry.item.heldAtMs) / 60_000))} min.`]),
      ...entry.states.map(anchorMark).filter((mark): mark is string => mark !== null),
    ];
    const conversation = options.titles?.get(message.conversation) ?? message.conversation;
    return { ...message, conversation, marks, ...(followed ? { followed: true as const } : {}) };
  });
  const all = newestFirst.flatMap((entry) => entry.states);
  const distinct = [...new Map(all.map((state) => [anchorKey(state.anchor), state])).values()];
  // The newest message's own unchecked anchors are in its marks; the others' lead the block.
  const newestKeys = new Set(
    (newestFirst[0]?.states ?? []).map((state) => anchorKey(state.anchor)),
  );
  const unchecked = [
    // A check that failed outright names no anchors, so the batch says it checked none.
    ...(options.checkFailed === true
      ? ["The anchors these messages name were not checked: the check failed."]
      : []),
    ...distinct
      .filter((state) => state.verdict === "unverified" && !newestKeys.has(anchorKey(state.anchor)))
      .map((state) => uncheckedLine(state as AnchorState & { verdict: "unverified" })),
  ];
  const state = distinct.map(stateLine).filter((line): line is string => line !== null);
  const words = new Set(messages.map((message) => message.message.trim()));
  const text = waitedText({
    messages,
    unchecked,
    state,
    checkedAtMs,
    recent: recent.filter((turn) => !words.has(turn.text.trim())),
    ...(early ? { early: true as const } : {}),
    ...(options.held === undefined ? {} : { held: options.held }),
    ...(options.counted === undefined ? {} : { counted: options.counted }),
  });
  return { text, members: newestFirst.map((entry) => entry.item.delivery.deliveryId) };
}
