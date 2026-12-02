// The wake of a captured commitment's holder (ADR-0696, "What the gate sees"). Capture runs in the
// knowledge resident after a turn's `Stop`, so a commitment it finds with nothing to wait on reached
// no gate. The core-link resident looks when it starts, when a turn ends, and whenever the capture
// queue changes; each such commitment whose holder has no turn running becomes the holder's next
// turn, through event resume's delivery, once per item version. The wake is recorded before it is
// delivered, and the delivery is confirmed by a record of its own: a record the store cannot take
// wakes no one and raises the owner's attention item, and a recorded wake no confirmation names,
// as after a restart, is delivered again under its recorded ID. A wake is never skipped silently,
// and a confirmed one is never repeated.
import { wakeKey, type CapturedCommitment } from "@lervo/repository-knowledge-runtime";
import type {
  AgentCommitmentWakeDeliveredEventPayload,
  AgentCommitmentWokenEventPayload,
} from "@lervo/schemas";

import { DELIVERY_ATTEMPTS, retryDelayMs } from "./event-resume.js";

/** A recorded wake no delivery confirmed, with the `deliveryId` its record names. */
export interface RecordedWake {
  readonly commitment: CapturedCommitment;
  readonly deliveryId: string;
}

/** One repository's look: the commitments whose holders wake, or why it could not tell. */
export type CapturedWakeCheck =
  /** The store holds no memory (below schema 21), or nothing captured waits for a wake. */
  | { readonly status: "idle" }
  /** The store, or the wake records, could not be read; nothing wakes until they are. */
  | { readonly status: "unreadable"; readonly reason: CapturedWakeMiss }
  | {
      readonly status: "checked";
      /** Versions not yet woken. */
      readonly waking: readonly CapturedCommitment[];
      /** Recorded wakes whose commitment is still open at that version, with no confirmation. */
      readonly undelivered: readonly RecordedWake[];
    };

/**
 * Why a wake waits: its record could not be written, the records or the store could not be read,
 * or its delivery failed `DELIVERY_ATTEMPTS` times in a row and is still tried.
 */
export type CapturedWakeMiss =
  "record_unwritable" | "records_unreadable" | "store_unreadable" | "delivery_failed";

/** One reason wakes wait, and the commitments it holds back (none when nothing could be read). */
export interface CapturedWakeMissNote {
  readonly reason: CapturedWakeMiss;
  readonly itemIds: readonly string[];
}

export interface CapturedWakePorts {
  /** The host's repositories, looked at when the resident starts. */
  repositories(): Promise<readonly string[]>;
  /** The repository a session works in, or null when the room does not know it. */
  repositoryOf(sessionId: string): Promise<string | null>;
  check(root: string, now: Date): Promise<CapturedWakeCheck>;
  /** Whether a turn of the agent runs now, as far as the room saw. */
  running(agentId: string): Promise<boolean>;
  /** Records the wake in the event store, with no pending marker: one it cannot take is lost. */
  record(
    root: string,
    payload: AgentCommitmentWokenEventPayload,
  ): Promise<"recorded" | "inactive" | "unavailable">;
  /** Gives the holder's session Lervo's line; false when no session of the agent can take it. */
  deliver(commitment: CapturedCommitment, message: string, deliveryId: string): Promise<boolean>;
  /**
   * Confirms a delivery; one the store cannot take waits in the gate's pending marker, which the
   * look counts (`pending`), and `unavailable` when even that failed.
   */
  confirm(
    root: string,
    payload: AgentCommitmentWakeDeliveredEventPayload,
  ): Promise<"recorded" | "inactive" | "pending" | "unavailable">;
  /**
   * Keeps the owner's attention record of the reasons wakes wait, removing it when none does;
   * false when the record could not be written.
   */
  noteMiss(root: string, misses: readonly CapturedWakeMissNote[], now: Date): Promise<boolean>;
  /**
   * Watches the repository's capture queue, or answers null when it cannot; `failed` once a watch
   * that was armed stops.
   */
  watchQueue(root: string, changed: () => void, failed: () => void): (() => void) | null;
  /** Whether turns of the repository still wait for capture. */
  queued(root: string): Promise<boolean>;
  /** Tells the resident's log what the wake could not do; it never throws. */
  report(root: string, message: string): void;
  schedule(run: () => void, delayMs: number): () => void;
  newId(): string;
  now(): Date;
}

/** How long a burst of queue changes settles before the look. */
export const QUEUE_SETTLE_MS = 1_000;
/** Without a queue watch, how often a repository with queued turns is looked at. */
export const UNWATCHED_LOOK_MS = 60_000;

/** Lervo's line to the holder: the commitment, and the ways its turn can end. */
export function capturedWakeMessage(commitment: CapturedCommitment): string {
  return (
    `Lervo captured a commitment from one of your earlier turns after that turn ended: ` +
    `"${commitment.subject}" (${commitment.itemId}). It waits on nothing, so act on it now: ` +
    `finish it (lervo agent commitment done), record what it waits on (wait), or hand it over ` +
    `(hand). If that turn took on no such work, withdraw it (lervo agent commitment withdraw).`
  );
}

/** A recorded wake waiting for its holder's session to take the line, under its recorded ID. */
interface Undelivered extends RecordedWake {
  readonly root: string;
  attempts: number;
  notBefore: number;
}

export class CapturedWake {
  private readonly roots = new Set<string>();
  /** Wakes this process recorded, by item and version: never recorded again. */
  private readonly woken = new Set<string>();
  /** Wakes this process delivered, so one whose confirmation could not be kept is not repeated. */
  private readonly delivered = new Set<string>();
  private readonly undelivered = new Map<string, Undelivered>();
  private readonly failures = new Map<string, number>();
  private readonly notBefore = new Map<string, number>();
  private readonly watches = new Map<string, (() => void) | null>();
  /** Repositories with a miss reported, so a lasting one is logged once. */
  private readonly missed = new Set<string>();
  private cancel: (() => void) | null = null;
  private running: Promise<void> | null = null;
  private again: number | null = null;

  constructor(private readonly ports: CapturedWakePorts) {}

  /**
   * The resident started: every repository is looked at, so recorded wakes no delivery confirmed
   * are delivered again, and each queue is watched while it holds turns.
   */
  async start(): Promise<void> {
    const roots = await this.ports.repositories().catch(() => []);
    for (const root of roots) this.roots.add(root);
    if (roots.length > 0) this.arm(0);
  }

  /** A turn ended in `sessionId`: its capture is queued, so the queue is watched and looked at. */
  async wake(sessionId: string): Promise<void> {
    const root = await this.ports.repositoryOf(sessionId).catch(() => null);
    if (root === null) return;
    this.roots.add(root);
    this.watch(root);
    this.arm(0);
  }

  private watch(root: string): void {
    if (this.watches.has(root)) return;
    const look = () => {
      this.roots.add(root);
      this.arm(QUEUE_SETTLE_MS);
    };
    // A watch that stopped is dropped, so the next turn's end arms another; the look runs now.
    const stop = this.ports.watchQueue(root, look, () => {
      this.watches.delete(root);
      look();
    });
    if (stop === null)
      this.ports.report(root, "could not watch the capture queue; looking again each minute");
    this.watches.set(root, stop);
  }

  private unwatch(root: string): void {
    this.watches.get(root)?.();
    this.watches.delete(root);
  }

  private arm(delayMs: number): void {
    // A request during a look is kept, and armed once the look settles.
    if (this.running !== null) {
      this.again = Math.min(this.again ?? delayMs, delayMs);
      return;
    }
    if (this.cancel !== null) return;
    this.cancel = this.ports.schedule(() => {
      this.cancel = null;
      this.running = this.look().then(
        (next) => this.settle(next),
        () => this.settle(null),
      );
    }, delayMs);
  }

  private settle(next: number | null): void {
    this.running = null;
    const again = this.again;
    this.again = null;
    const delay = again === null ? next : next === null ? again : Math.min(again, next);
    if (delay !== null) this.arm(delay);
  }

  /** Retries due deliveries, then looks at each due repository; answers when to look next. */
  async look(): Promise<number | null> {
    let next: number | null = null;
    const soon = (delayMs: number): void => {
      next = next === null ? delayMs : Math.min(next, delayMs);
    };
    for (const [key, waiting] of [...this.undelivered])
      if (waiting.notBefore <= this.ports.now().getTime()) await this.deliver(key, waiting);
    for (const root of [...this.roots]) {
      const due = (this.notBefore.get(root) ?? 0) - this.ports.now().getTime();
      if (due > 0) soon(due);
      else {
        const delay = await this.lookAt(root);
        if (delay !== null) soon(delay);
      }
    }
    for (const waiting of this.undelivered.values())
      soon(Math.max(0, waiting.notBefore - this.ports.now().getTime()));
    return next;
  }

  /** One repository's look; answers when it should be looked at again, or null. */
  private async lookAt(root: string): Promise<number | null> {
    const now = this.ports.now();
    const checked = await this.ports
      .check(root, now)
      .catch((): CapturedWakeCheck => ({ status: "unreadable", reason: "store_unreadable" }));
    const misses: CapturedWakeMissNote[] = [];
    if (checked.status === "unreadable") misses.push({ reason: checked.reason, itemIds: [] });
    if (checked.status !== "unreadable") await this.requeue(root, checked);
    if (checked.status === "checked") {
      const unrecorded: string[] = [];
      for (const commitment of checked.waking)
        if (!(await this.wakeOne(root, commitment))) unrecorded.push(commitment.itemId);
      if (unrecorded.length > 0) misses.push({ reason: "record_unwritable", itemIds: unrecorded });
    }
    const blocked = misses.length > 0;
    const failed = [...this.undelivered.values()]
      .filter((waiting) => waiting.root === root && waiting.attempts >= DELIVERY_ATTEMPTS)
      .map((waiting) => waiting.commitment.itemId);
    if (failed.length > 0) misses.push({ reason: "delivery_failed", itemIds: failed });
    const noted = await this.ports.noteMiss(root, misses, now).catch(() => false);
    if (misses.length > 0 && (!this.missed.has(root) || !noted))
      this.ports.report(
        root,
        `woke no one for ${misses
          .map(
            ({ reason, itemIds }) =>
              `${reason}${itemIds.length > 0 ? `: ${itemIds.join(", ")}` : ""}`,
          )
          .join("; ")}; trying again` +
          (noted ? "" : ", and the attention record could not be written either"),
      );
    if (misses.length > 0) this.missed.add(root);
    else this.missed.delete(root);
    if (!blocked) {
      this.failures.delete(root);
      this.notBefore.delete(root);
      return this.afterLook(root);
    }
    // Until the record can be written, or the records read, nothing new wakes; looked at again,
    // backing off. A failing delivery retries on its own schedule.
    const failures = (this.failures.get(root) ?? 0) + 1;
    this.failures.set(root, failures);
    this.notBefore.set(root, this.ports.now().getTime() + retryDelayMs(failures));
    return retryDelayMs(failures);
  }

  /**
   * Queues each recorded wake of `root` no delivery confirmed, as after a restart between its
   * record and its delivery, and drops a queued one whose commitment closed or changed.
   */
  private async requeue(
    root: string,
    checked: Exclude<CapturedWakeCheck, { status: "unreadable" }>,
  ): Promise<void> {
    const open = checked.status === "checked" ? checked.undelivered : [];
    const keys = new Set(open.map(({ commitment }) => wakeKey(commitment)));
    for (const [key, waiting] of [...this.undelivered])
      if (waiting.root === root && !keys.has(key)) this.undelivered.delete(key);
    for (const { commitment, deliveryId } of open) {
      const key = wakeKey(commitment);
      if (this.delivered.has(key) || this.undelivered.has(key)) continue;
      const waiting = { root, commitment, deliveryId, attempts: 0, notBefore: 0 };
      this.undelivered.set(key, waiting);
      await this.deliver(key, waiting);
    }
  }

  /** Whether the look is done with `root`: it stops once no turn there waits for capture. */
  private async afterLook(root: string): Promise<number | null> {
    if (await this.ports.queued(root).catch(() => true)) {
      this.watch(root);
      return this.watches.get(root) === null ? UNWATCHED_LOOK_MS : null;
    }
    this.unwatch(root);
    this.roots.delete(root);
    return null;
  }

  /**
   * Wakes the holder of one commitment version, or leaves it: a holder whose turn runs meets it at
   * that turn's `Stop`. Answers false only when the wake's record could not be written.
   */
  private async wakeOne(root: string, commitment: CapturedCommitment): Promise<boolean> {
    const key = wakeKey(commitment);
    if (this.woken.has(key)) return true;
    if (await this.ports.running(commitment.agentId).catch(() => false)) return true;
    const deliveryId = this.ports.newId();
    const recorded = await this.ports
      .record(root, {
        agentId: commitment.agentId,
        itemId: commitment.itemId,
        contentHash: commitment.contentHash,
        deliveryId,
        occurredAt: this.ports.now().toISOString(),
      })
      .catch(() => "unavailable" as const);
    if (recorded === "unavailable") return false;
    this.woken.add(key);
    if (recorded === "inactive") return true;
    const waiting = { root, commitment, deliveryId, attempts: 0, notBefore: 0 };
    this.undelivered.set(key, waiting);
    await this.deliver(key, waiting);
    return true;
  }

  /**
   * Delivers one recorded wake and confirms it. A failure is tried again, backing off to every 15
   * minutes; after `DELIVERY_ATTEMPTS` the repository's next look raises `delivery_failed`, and a
   * later delivery clears it.
   */
  private async deliver(key: string, waiting: Undelivered): Promise<void> {
    const { root, commitment, deliveryId } = waiting;
    const delivered = await this.ports
      .deliver(commitment, capturedWakeMessage(commitment), deliveryId)
      .catch(() => false);
    if (delivered) {
      this.undelivered.delete(key);
      this.delivered.add(key);
      if (waiting.attempts >= DELIVERY_ATTEMPTS) this.roots.add(root);
      const confirmed = await this.ports
        .confirm(root, {
          agentId: commitment.agentId,
          itemId: commitment.itemId,
          contentHash: commitment.contentHash,
          deliveryId,
          occurredAt: this.ports.now().toISOString(),
        })
        .catch(() => "unavailable" as const);
      if (confirmed === "unavailable")
        this.ports.report(
          root,
          `the delivery of ${commitment.itemId} was not confirmed; a restart may deliver it again`,
        );
      return;
    }
    waiting.attempts += 1;
    waiting.notBefore = this.ports.now().getTime() + retryDelayMs(waiting.attempts);
    if (waiting.attempts === DELIVERY_ATTEMPTS) {
      // The owner sees it from the repository's next look, which this look runs.
      this.roots.add(root);
      this.ports.report(
        root,
        `could not wake the holder of ${commitment.itemId} after ${waiting.attempts} attempts; ` +
          `still trying every 15 minutes`,
      );
      return;
    }
    if (waiting.attempts < DELIVERY_ATTEMPTS)
      this.ports.report(
        root,
        `could not wake the holder of ${commitment.itemId}; trying again later`,
      );
  }
}
