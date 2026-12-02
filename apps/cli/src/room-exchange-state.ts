// The routing state's record of what the room holds back (Lervo ADE rooms, "Bounds" and "A busy
// agent"): the older held messages a recipient's queue only counts, and the conversations whose
// loop stopped. Identifiers, names, counts, and times only, never message text.
import type { RoomMention } from "./room-ledger.js";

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
  /**
   * The merged mentions, newest {@link COUNTED_MENTIONS}, which close with the batch that counts
   * them, as a cut message's does: its line tells the receiver how to get the text back.
   */
  readonly mentions?: readonly CountedMention[];
}

/** A merged mention, which the batch that counts it records as received and closes. */
export interface CountedMention {
  readonly deliveryId: string;
  readonly depth: number;
  readonly mention: RoomMention;
}

/** A loop the exchange stopped in a conversation, and who decides whether it goes on. */
export interface ExchangeStop {
  /** The loop: a conversation can hold several, each with its own agents and decision. */
  readonly loopId: string;
  readonly workspaceId: string;
  readonly reason: "loop" | "depth";
  readonly atMs: number;
  /** The agents of the loop: deliveries between two of them wait for the decision. */
  readonly agents: readonly string[];
  /**
   * The agents whose turn may resume the loop: the product owner when one is hired, else the
   * lead, from inside the loop too, which is then Lervo debt. Empty, only the owner's turn resumes
   * it, as when no product owner is hired and the conversation has no lead.
   */
  readonly deciders: readonly string[];
  /** The agents the loop's summary went to: the deciders, and the lead. */
  readonly informed?: readonly string[];
  /** No product owner is hired, so the loop is Lervo debt besides the lead's turn. */
  readonly noProductOwner?: true;
}

/**
 * A loop its own lead resumed from inside, with no product owner hired: no other agent could
 * decide it, so the resume goes ahead and Lervo keeps it as its debt, visible for a day.
 */
export interface ExchangeDebt {
  readonly workspaceId: string;
  readonly loopId: string;
  /** The lead that resumed its own loop. */
  readonly agentId: string;
  readonly atMs: number;
  readonly repositoryRoot?: string;
}

export const EXCHANGE_STOPS_LIMIT = 64;
export const EXCHANGE_DEBTS_LIMIT = 64;
const COUNTED_SENDERS = 16;
/** Merged mentions a count keeps to close, per recipient. */
export const COUNTED_MENTIONS = 64;
const COUNTED_LIMIT = 256;

export interface ExchangeSlice {
  readonly counted: readonly ExchangeCounted[];
  readonly stopped: readonly ExchangeStop[];
  readonly debts: readonly ExchangeDebt[];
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
  | { readonly kind: "exchange_debt"; readonly debt: ExchangeDebt }
  /** Resumes the conversation's loops `loopIds`, or every one of them when absent. */
  | {
      readonly kind: "exchange_resumed";
      readonly workspaceId: string;
      readonly loopIds?: readonly string[];
    };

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
          mentions: [...(kept.mentions ?? []), ...(counted.mentions ?? [])].slice(
            -COUNTED_MENTIONS,
          ),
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
          ...slice.stopped.filter((stop) => stop.loopId !== change.stop.loopId),
          change.stop,
        ].slice(-EXCHANGE_STOPS_LIMIT),
      };
    case "exchange_debt":
      return {
        ...slice,
        debts: [
          ...slice.debts.filter((debt) => debt.loopId !== change.debt.loopId),
          change.debt,
        ].slice(-EXCHANGE_DEBTS_LIMIT),
      };
    case "exchange_resumed":
      return {
        ...slice,
        stopped: slice.stopped.filter(
          (stop) =>
            stop.workspaceId !== change.workspaceId ||
            (change.loopIds !== undefined && !change.loopIds.includes(stop.loopId)),
        ),
      };
  }
}

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const count = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;
const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
const names = (value: unknown): value is string[] => Array.isArray(value) && value.every(text);

export function isCountedMention(value: unknown): value is CountedMention {
  const item = record(value);
  const mention = record(item?.mention);
  return (
    item !== null &&
    text(item.deliveryId) &&
    count(item.depth) &&
    mention !== null &&
    text(mention.repositoryRoot) &&
    text(mention.provider) &&
    text(mention.workspaceId) &&
    text(mention.fromAgentId) &&
    text(mention.toAgentId) &&
    typeof mention.joins === "boolean"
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
    count(counted.oldestAtMs) &&
    (counted.repositoryRoot === undefined || text(counted.repositoryRoot)) &&
    (counted.mentions === undefined ||
      (Array.isArray(counted.mentions) && counted.mentions.every(isCountedMention)))
  );
}

export function isExchangeDebt(value: unknown): value is ExchangeDebt {
  const debt = record(value);
  return (
    debt !== null &&
    text(debt.workspaceId) &&
    text(debt.loopId) &&
    text(debt.agentId) &&
    count(debt.atMs) &&
    (debt.repositoryRoot === undefined || text(debt.repositoryRoot))
  );
}

export function isExchangeStop(value: unknown): value is ExchangeStop {
  const stop = record(value);
  return (
    stop !== null &&
    text(stop.loopId) &&
    text(stop.workspaceId) &&
    (stop.reason === "loop" || stop.reason === "depth") &&
    count(stop.atMs) &&
    names(stop.agents) &&
    names(stop.deciders) &&
    (stop.informed === undefined || names(stop.informed)) &&
    (stop.noProductOwner === undefined || stop.noProductOwner === true)
  );
}
