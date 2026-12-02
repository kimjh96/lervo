// The routing state's record of the exchange budget as a backstop (Lervo ADE rooms, "Bounds"):
// the deliveries the budget or a stopped loop holds, the older ones a recipient's queue only
// counts, and the conversations whose loop stopped. Identifiers, names, counts, digests, and times
// only, never message text: a held message's text is read back from its sender's transcript.

/** Why a delivery waits: the window was full, or its conversation's loop stopped. */
export type HoldReason = "window" | "loop" | "depth";

/** What keeps a pending delivery held by the exchange, and lets its turn be built again. */
export interface ExchangeHold {
  readonly reason: HoldReason;
  readonly workspaceId: string;
  /** The recipient. */
  readonly agentId: string;
  /** The recipient's session the turn was made for, or none when it joins. */
  readonly toSessionId?: string;
  readonly fromAgentId: string;
  /** The sender's role name, which the rebuilt turn's first line shows. */
  readonly fromRole: string;
  /** The sender's session, whose transcript holds the message after a restart. */
  readonly fromSessionId?: string;
  /** How the delivered turn opens: a mention, the answer to one, or progress. */
  readonly kind: "mention" | "answer" | "progress";
  /** A digest of the sender's message, which finds it in the sender's transcript. */
  readonly messageDigest: string;
}

/** A recipient's oldest held messages, merged at the queue's bound: counted, never dropped. */
export interface ExchangeCounted {
  readonly workspaceId: string;
  readonly agentId: string;
  readonly count: number;
  /** The senders' display names, at most {@link COUNTED_SENDERS}. */
  readonly senders: readonly string[];
  readonly oldestAtMs: number;
}

/** A conversation whose loop stopped, and who decides whether it goes on. */
export interface ExchangeStop {
  readonly workspaceId: string;
  readonly reason: "loop" | "depth";
  readonly atMs: number;
  /** The agents of the loop: deliveries between two of them wait for the decision. */
  readonly agents: readonly string[];
  /** The agents the loop's summary went to; a turn of one of them may resume it. */
  readonly deciders: readonly string[];
  /** No product owner is hired, so the loop is Lervo debt besides the lead's turn. */
  readonly noProductOwner?: true;
}

/** Held messages one recipient keeps in full; older ones are counted. A batch shows no more. */
export const EXCHANGE_HELD_PER_RECIPIENT = 24;
/** Held messages kept in full across every recipient. */
export const EXCHANGE_HELD_LIMIT = 256;
export const EXCHANGE_STOPS_LIMIT = 64;
const COUNTED_SENDERS = 16;
const COUNTED_LIMIT = 256;

export interface ExchangeSlice {
  readonly counted: readonly ExchangeCounted[];
  readonly stopped: readonly ExchangeStop[];
}

/** One change to the exchange's part of the routing state. */
export type ExchangeChange =
  | {
      readonly kind: "exchange_counted";
      readonly counted: ExchangeCounted;
      /** The held deliveries the count now stands for, which leave the pending list. */
      readonly deliveryIds: readonly string[];
    }
  | { readonly kind: "exchange_uncounted"; readonly workspaceId: string; readonly agentId: string }
  /** Held deliveries a released batch now carries: pending as its members, held no longer. */
  | { readonly kind: "exchange_batched"; readonly deliveryIds: readonly string[] }
  | { readonly kind: "exchange_stopped"; readonly stop: ExchangeStop }
  | { readonly kind: "exchange_resumed"; readonly workspaceId: string };

const same = (a: { workspaceId: string; agentId: string }, workspaceId: string, agentId: string) =>
  a.workspaceId === workspaceId && a.agentId === agentId;

/** Adds `counted` to what the recipient's queue already counts. */
export function withCounted(
  list: readonly ExchangeCounted[],
  counted: ExchangeCounted,
): ExchangeCounted[] {
  const kept = list.find((item) => same(item, counted.workspaceId, counted.agentId));
  const others = list.filter((item) => item !== kept);
  const merged: ExchangeCounted =
    kept === undefined
      ? counted
      : {
          ...counted,
          count: kept.count + counted.count,
          senders: [...new Set([...kept.senders, ...counted.senders])].slice(0, COUNTED_SENDERS),
          oldestAtMs: Math.min(kept.oldestAtMs, counted.oldestAtMs),
        };
  return [...others, merged].slice(-COUNTED_LIMIT);
}

/** The exchange's part of `slice` after `change`; applying it twice leaves what once leaves. */
export function applyExchangeChange<T extends ExchangeSlice>(slice: T, change: ExchangeChange): T {
  switch (change.kind) {
    // The pending deliveries are the routing state's; it applies these two there.
    case "exchange_batched":
      return slice;
    case "exchange_counted":
      return { ...slice, counted: withCounted(slice.counted, change.counted) };
    case "exchange_uncounted":
      return {
        ...slice,
        counted: slice.counted.filter((item) => !same(item, change.workspaceId, change.agentId)),
      };
    case "exchange_stopped":
      return {
        ...slice,
        stopped: [
          ...slice.stopped.filter((stop) => stop.workspaceId !== change.stop.workspaceId),
          change.stop,
        ].slice(-EXCHANGE_STOPS_LIMIT),
      };
    case "exchange_resumed":
      return {
        ...slice,
        stopped: slice.stopped.filter((stop) => stop.workspaceId !== change.workspaceId),
      };
  }
}

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
const names = (value: unknown): value is string[] => Array.isArray(value) && value.every(text);

const HOLD_REASONS: readonly unknown[] = ["window", "loop", "depth"] satisfies HoldReason[];
const KINDS: readonly unknown[] = [
  "mention",
  "answer",
  "progress",
] satisfies ExchangeHold["kind"][];

export function isExchangeHold(value: unknown): value is ExchangeHold {
  const hold = record(value);
  return (
    hold !== null &&
    HOLD_REASONS.includes(hold.reason) &&
    text(hold.workspaceId) &&
    text(hold.agentId) &&
    (hold.toSessionId === undefined || text(hold.toSessionId)) &&
    text(hold.fromAgentId) &&
    text(hold.fromRole) &&
    (hold.fromSessionId === undefined || text(hold.fromSessionId)) &&
    KINDS.includes(hold.kind) &&
    text(hold.messageDigest)
  );
}

export function isExchangeCounted(value: unknown): value is ExchangeCounted {
  const counted = record(value);
  return (
    counted !== null &&
    text(counted.workspaceId) &&
    text(counted.agentId) &&
    count(counted.count) &&
    counted.count > 0 &&
    names(counted.senders) &&
    count(counted.oldestAtMs)
  );
}

export function isExchangeStop(value: unknown): value is ExchangeStop {
  const stop = record(value);
  return (
    stop !== null &&
    text(stop.workspaceId) &&
    (stop.reason === "loop" || stop.reason === "depth") &&
    count(stop.atMs) &&
    names(stop.agents) &&
    names(stop.deciders) &&
    (stop.noProductOwner === undefined || stop.noProductOwner === true)
  );
}
