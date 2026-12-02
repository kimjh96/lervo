// The routing state's record of what the room holds back (Lervo ADE rooms, "Bounds" and "A busy
// agent"): the older held messages a recipient's queue only counts, and the conversations whose
// loop stopped. Identifiers, names, counts, and times only, never message text.

/** Why a delivery waits: its session's turn runs, the window was full, or its loop stopped. */
export type HoldReason = "busy" | "window" | "loop" | "depth";

/** How a held delivery's turn opens: a mention, the answer to one, or progress. */
export type HeldKind = "mention" | "answer" | "progress";

/** A recipient's oldest held messages, merged at the queue's bound: counted, never dropped. */
export interface ExchangeCounted {
  readonly workspaceId: string;
  readonly agentId: string;
  readonly count: number;
  /** The senders' display names, at most {@link COUNTED_SENDERS}. */
  readonly senders: readonly string[];
  readonly oldestAtMs: number;
  /** The repository the merged mentions were recorded in, which attention reads by. */
  readonly repositoryRoot?: string;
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
      readonly kind: "held_counted";
      readonly counted: ExchangeCounted;
      /** The held deliveries the count now stands for, which leave the pending list. */
      readonly deliveryIds: readonly string[];
    }
  | { readonly kind: "held_uncounted"; readonly workspaceId: string; readonly agentId: string }
  /** Held deliveries a released batch now carries: pending as its members, held no longer. */
  | { readonly kind: "held_batched"; readonly deliveryIds: readonly string[] }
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
    case "held_batched":
      return slice;
    case "held_counted":
      return { ...slice, counted: withCounted(slice.counted, change.counted) };
    case "held_uncounted":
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

export function isExchangeCounted(value: unknown): value is ExchangeCounted {
  const counted = record(value);
  return (
    counted !== null &&
    text(counted.workspaceId) &&
    text(counted.agentId) &&
    count(counted.count) &&
    counted.count > 0 &&
    names(counted.senders) &&
    count(counted.oldestAtMs) &&
    (counted.repositoryRoot === undefined || text(counted.repositoryRoot))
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
