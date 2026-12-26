// Which repositories a look need not read (ADR-0980). A look read the records of all of them on
// every change of one: on 2026-12-25, 5,689 looks read 45,512 times, and 90% gave out nothing. Now a
// repository rests from the look that read it until its records change, a time they name comes, or
// what it waits for outside them is asked again.
import {
  heldLandedWaits,
  heldRunWaits,
  landingCommits,
  nextWaitEnd,
  ownerCallKeys,
  pendingWorkCalls,
  type WorkLedger,
} from "@lervo/repository-knowledge";

import type { WorkRoomPorts } from "./work-room-port-contract.js";

/**
 * Why a look was asked for: the `records` changed or a time of theirs came, or something about the
 * `sessions` did, such as a turn that ended, which may free a call of any repository.
 */
export type LookCause = "records" | "sessions";

/**
 * How long a look may go by what an earlier one found outside the records, or could not read.
 * Nothing says when that moves: a branch in Git, a runner that died, the owner's delegate, a
 * conversation's team, a store that is locked.
 */
const OUTSIDE_KNOWN_MS = 30_000;

interface Rest {
  /** Where the records stood when they were read. */
  readonly head: number;
  /** When the records next move by themselves, or null for never. */
  readonly nextAt: string | null;
  /** Whether it also waits for something outside its records. */
  readonly outside: boolean;
}

/**
 * Whether the repository waits for something its records will not say: a session that is busy, the
 * owner's delegate, a branch in Git, or a runner. A wait past its deadline that is still held was
 * not written, and is tried again.
 */
function waitsOutside(ledger: WorkLedger, now: string): boolean {
  const waitEnd = nextWaitEnd(ledger);
  return (
    (waitEnd !== null && Date.parse(waitEnd) <= Date.parse(now)) ||
    heldRunWaits(ledger).length > 0 ||
    heldLandedWaits(ledger).length > 0 ||
    landingCommits(ledger).length > 0 ||
    ownerCallKeys(ledger).length > 0 ||
    pendingWorkCalls(ledger, now).length > 0
  );
}

/**
 * The repositories at rest. What is outside the records is asked for all of them at one look, not
 * for each at its own time: else each look that skips one arms the timer for it, and the
 * repositories wake each other for ever.
 */
export class RestingRepositories {
  private readonly resting = new Map<string, Rest>();
  /** When a look last asked what is outside the records, and whether this look asks it. */
  private askedMs: number | null = null;
  private asks = true;

  constructor(private readonly ports: Pick<WorkRoomPorts, "recordsHead" | "now">) {}

  /** A look begins. */
  look(cause: LookCause): void {
    const now = Date.parse(this.ports.now());
    const known = this.askedMs === null ? Infinity : now - this.askedMs;
    // A clock that moved backward does not say how old an answer is.
    this.asks = cause === "sessions" || known < 0 || known >= OUTSIDE_KNOWN_MS;
    if (this.asks) this.askedMs = now;
  }

  /** The look could not list the repositories, so it asked nothing: the next one asks for it. */
  unlisted(): void {
    this.askedMs = null;
  }

  /** When a look comes again for what this one could not read. */
  retryAt(): string {
    return new Date(Date.parse(this.ports.now()) + OUTSIDE_KNOWN_MS).toISOString();
  }

  /** Where the repository's records stand, taken before they are read; null when not known. */
  headOf(root: string): number | null {
    return this.ports.recordsHead?.(root) ?? null;
  }

  /**
   * The repository was read, its records from `head` on: it rests, unless that is not known.
   * `asksAgain`: its waits left something to ask that the records do not show.
   */
  read(
    root: string,
    head: number | null,
    ledger: WorkLedger,
    left: { readonly nextAt: string | null; readonly asksAgain: boolean },
  ): void {
    if (head === null) return;
    const outside = left.asksAgain || waitsOutside(ledger, this.ports.now());
    this.resting.set(root, { head, nextAt: left.nextAt, outside });
  }

  /**
   * Whether the repository rests at this look, and when a look has to read it at the latest; null,
   * and its rest is over, when this look reads it.
   */
  of(root: string): { readonly until: string | null } | null {
    const rest = this.resting.get(root);
    if (rest === undefined) return null;
    const { nextAt, outside } = rest;
    const came = nextAt !== null && Date.parse(nextAt) <= Date.parse(this.ports.now());
    if (came || (outside && this.asks) || this.headOf(root) !== rest.head) {
      this.resting.delete(root);
      return null;
    }
    if (!outside || this.askedMs === null) return { until: nextAt };
    const asked = new Date(this.askedMs + OUTSIDE_KNOWN_MS).toISOString();
    return { until: nextAt !== null && Date.parse(nextAt) < Date.parse(asked) ? nextAt : asked };
  }
}
