// Host check slot admission (ADR-0717): which tickets still count, and whether one may hold a
// slot now. Fewer than the cap hold, and the oldest waiting tickets fill the free slots first.

/** One waiting or holding process. It names no command, path, repository, or session. */
import { inOneOrder } from "@lervo/name-order-contract";

export interface CheckSlotTicket {
  readonly ticket: string;
  readonly ownerPid: number;
  readonly requestedAt: number;
  readonly lastSeenAt: number;
  readonly admittedAt: number | null;
}

/**
 * How long a ticket counts without its owner refreshing it. A waiting process refreshes about once
 * a second and a holder every 20 seconds, so only a stopped or replaced owner stays silent this long.
 */
export const CHECK_SLOT_SILENT_MS = 120_000;

/** A third of the host's available parallelism, rounded down, and at least one. */
export function defaultCheckSlotCap(parallelism: number): number {
  return Math.max(1, Math.floor(parallelism / 3));
}

/**
 * Whether a ticket still counts: its owner is alive and was seen within {@link CHECK_SLOT_SILENT_MS}.
 * A reused process ID cannot keep a ticket, because the new process never refreshes it.
 */
export function checkSlotTicketLive(
  ticket: CheckSlotTicket,
  now: number,
  alive: (pid: number) => boolean,
): boolean {
  return now - ticket.lastSeenAt < CHECK_SLOT_SILENT_MS && alive(ticket.ownerPid);
}

export type CheckSlotStanding =
  | { readonly admitted: true }
  | {
      readonly admitted: false;
      /** The ticket's place among the waiting tickets, from 1. */
      readonly place: number;
      readonly holding: number;
      readonly waiting: number;
    };

const oldestFirst = (left: CheckSlotTicket, right: CheckSlotTicket) =>
  left.requestedAt - right.requestedAt || inOneOrder(left.ticket, right.ticket);

/** Where `ticket` stands among the live tickets under `cap`. A ticket not among them is last. */
export function checkSlotStanding(
  live: readonly CheckSlotTicket[],
  cap: number,
  ticket: string,
): CheckSlotStanding {
  const holding = live.filter((entry) => entry.admittedAt !== null);
  if (holding.some((entry) => entry.ticket === ticket)) return { admitted: true };
  const waiting = live.filter((entry) => entry.admittedAt === null).sort(oldestFirst);
  const index = waiting.findIndex((entry) => entry.ticket === ticket);
  const position = index < 0 ? waiting.length : index;
  if (position < cap - holding.length) return { admitted: true };
  return {
    admitted: false,
    place: position + 1,
    holding: holding.length,
    waiting: Math.max(waiting.length, position + 1),
  };
}
