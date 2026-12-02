// The wake of a captured commitment's holder (ADR-0696, "What the gate sees"). Capture runs in the
// knowledge resident after a turn's `Stop`, so a commitment it finds with nothing to wait on reached
// no gate. The core-link resident looks when a turn ends and whenever the capture queue changes;
// each such commitment whose holder has no turn running becomes the holder's next turn, once per
// item version. So does one whose wait Lervo no longer watches (ADR-0699), so no stored promise is
// left waiting for nothing. The wake is delivered first and recorded after: a lost wake is the stall this prevents, and a repeated one is a turn the
// gate makes harmless. A delivery no session takes is tried again under the same ID and, past the
// bound, raises the owner's `commitment_delivery_failed` item while it keeps being tried. A record
// the store cannot take raises `commitment_wake_unrecorded` and is written again; this process
// never delivers that version again, and a resident that starts before the record is written
// delivers it at most once more.
import {
  readPrivateJsonFile,
  wakeKey,
  type CapturedCommitment,
} from "@lervo/repository-knowledge-runtime";
import type { AgentCommitmentWokenEventPayload } from "@lervo/schemas";

import { DELIVERY_ATTEMPTS, retryDelayMs, roomCommitmentDelivery } from "./commitment-delivery.js";
import { HOSTED_LAUNCH_FILE_BYTES, isHostedLaunchRecord } from "./hosted-launch-records.js";
import type { SessionActivity } from "./room-activity.js";
import type { RoomLink } from "./room-link.js";

/** One repository's look: the commitments whose holders wake, or why it could not tell. */
export type CapturedWakeCheck =
  /** The store holds no memory (below schema 21), or nothing captured waits for a wake. */
  | { readonly status: "idle" }
  /** The store, or the wake records, could not be read; nothing wakes until they are. */
  | { readonly status: "unreadable"; readonly reason: CapturedWakeMiss }
  | { readonly status: "checked"; readonly waking: readonly CapturedCommitment[] };

/** Why a wake waits: its record could not be written, or the records could not be read. */
export type CapturedWakeMiss = "record_unwritable" | "records_unreadable" | "store_unreadable";

export interface CapturedWakePorts {
  /** The host's repositories, looked at when the resident starts. */
  repositories(): Promise<readonly string[]>;
  /** The repository a session works in, or null when the room does not know it. */
  repositoryOf(sessionId: string): Promise<string | null>;
  check(root: string, now: Date): Promise<CapturedWakeCheck>;
  /** Whether a turn of the agent runs now, as far as the room saw. */
  running(agentId: string): Promise<boolean>;
  /** Records a delivered wake in the event store; `unavailable` leaves it to be written again. */
  record(
    root: string,
    payload: AgentCommitmentWokenEventPayload,
  ): Promise<"recorded" | "inactive" | "unavailable">;
  /** Gives the holder's session Lervo's line; false when no session of the agent can take it. */
  deliver(commitment: CapturedCommitment, message: string, deliveryId: string): Promise<boolean>;
  /**
   * Keeps the owner's attention record of wakes that wait, `null` once none does; false when the
   * record could not be written.
   */
  noteMiss(
    root: string,
    miss: { reason: CapturedWakeMiss; itemIds: readonly string[] } | null,
    now: Date,
  ): Promise<boolean>;
  /**
   * Keeps the owner's record of wakes past the delivery bound, removing it when `itemIds` is empty;
   * false when it could not be written.
   */
  noteDeliveryFailed(root: string, itemIds: readonly string[], now: Date): Promise<boolean>;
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
  if (commitment.retiredWait !== null)
    return (
      `Your commitment "${commitment.subject}" (${commitment.itemId}) ${commitment.retiredWait}: ` +
      `Lervo does not watch GitHub to wake you any more. Look at it now and finish it (lervo agent ` +
      `commitment done), wait for a teammate's answer (wait --on room_answered --from <agent-id>), ` +
      `or hand it over (hand).`
    );
  return (
    `Lervo captured a commitment from one of your earlier turns after that turn ended: ` +
    `"${commitment.subject}" (${commitment.itemId}). It waits on nothing, so act on it now: ` +
    `finish it (lervo agent commitment done), record what it waits on (wait), or hand it over ` +
    `(hand). If that turn took on no such work, withdraw it (lervo agent commitment withdraw).`
  );
}

/** A wake waiting for its holder's session to take the line, under the ID its record will name. */
interface Undelivered {
  readonly root: string;
  readonly commitment: CapturedCommitment;
  readonly deliveryId: string;
  attempts: number;
  notBefore: number;
}

export class CapturedWake {
  private readonly roots = new Set<string>();
  /** Wakes this process delivered, by item and version: never delivered again. */
  private readonly woken = new Set<string>();
  private readonly undelivered = new Map<string, Undelivered>();
  /** Delivered wakes whose record the store could not take yet, by item and version. */
  private readonly unrecorded = new Map<
    string,
    { readonly root: string; readonly payload: AgentCommitmentWokenEventPayload }
  >();
  /** Repositories with wakes past the delivery bound on the owner's record. */
  private readonly undeliverable = new Set<string>();
  private readonly failures = new Map<string, number>();
  private readonly notBefore = new Map<string, number>();
  private readonly watches = new Map<string, (() => void) | null>();
  /** Repositories with a miss reported, so a lasting one is logged once. */
  private readonly missed = new Set<string>();
  private cancel: (() => void) | null = null;
  private running: Promise<void> | null = null;
  private again: number | null = null;

  constructor(private readonly ports: CapturedWakePorts) {}

  /** The resident started: every repository is looked at, and its queue watched while it holds turns. */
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
    // The queue is read before the store: capture writes its version before it removes the turn,
    // so a capture that finishes during the look keeps the repository looked at.
    const pending = await this.ports.queued(root).catch(() => true);
    for (const [key, { root: of, payload }] of [...this.unrecorded])
      if (of === root) await this.record(key, root, payload);
    const checked = await this.ports
      .check(root, now)
      .catch((): CapturedWakeCheck => ({ status: "unreadable", reason: "store_unreadable" }));
    if (checked.status === "checked")
      for (const commitment of checked.waking) await this.wakeOne(root, commitment);
    const misses = [...this.unrecorded.values()]
      .filter((each) => each.root === root)
      .map((each) => each.payload.itemId);
    const reason: CapturedWakeMiss | null =
      checked.status === "unreadable"
        ? checked.reason
        : misses.length > 0
          ? "record_unwritable"
          : null;
    const miss = reason === null ? null : { reason, itemIds: misses };
    const noted = await this.ports.noteMiss(root, miss, now).catch(() => false);
    if (miss === null) {
      this.missed.delete(root);
      this.failures.delete(root);
      this.notBefore.delete(root);
      return this.afterLook(root, pending);
    }
    if (!this.missed.has(root) || !noted)
      this.ports.report(
        root,
        `woke no one (${miss.reason}${misses.length > 0 ? `: ${misses.join(", ")}` : ""}); ` +
          `trying again${noted ? "" : ", and the attention record could not be written either"}`,
      );
    this.missed.add(root);
    // Until the records can be read and written, the look is tried again, backing off.
    const failures = (this.failures.get(root) ?? 0) + 1;
    this.failures.set(root, failures);
    this.notBefore.set(root, this.ports.now().getTime() + retryDelayMs(failures));
    return retryDelayMs(failures);
  }

  /** Whether the look is done with `root`: it stops once no turn there waits for capture. */
  private async afterLook(root: string, pending: boolean): Promise<number | null> {
    if (pending) {
      this.watch(root);
      return this.watches.get(root) === null ? UNWATCHED_LOOK_MS : null;
    }
    this.unwatch(root);
    this.roots.delete(root);
    return null;
  }

  /**
   * Wakes the holder of one commitment version, or leaves it: a holder whose turn runs meets it at
   * that turn's `Stop`, and a version this process delivered, or is delivering, is not woken again.
   */
  private async wakeOne(root: string, commitment: CapturedCommitment): Promise<void> {
    const key = wakeKey(commitment);
    if (this.woken.has(key) || this.undelivered.has(key)) return;
    if (await this.ports.running(commitment.agentId).catch(() => false)) return;
    const waiting = { root, commitment, deliveryId: this.ports.newId(), attempts: 0, notBefore: 0 };
    this.undelivered.set(key, waiting);
    await this.deliver(key, waiting);
  }

  /**
   * Delivers one wake, then records it. A failure is tried again under the same ID; past the bound
   * it raises the owner's record and is tried again every 15 minutes, never dropped.
   */
  private async deliver(key: string, waiting: Undelivered): Promise<void> {
    const { root, commitment, deliveryId } = waiting;
    const delivered = await this.ports
      .deliver(commitment, capturedWakeMessage(commitment), deliveryId)
      .catch(() => false);
    if (delivered) {
      this.undelivered.delete(key);
      this.woken.add(key);
      await this.noteDeliveries(root);
      await this.record(key, root, {
        agentId: commitment.agentId,
        itemId: commitment.itemId,
        contentHash: commitment.contentHash,
        deliveryId,
        occurredAt: this.ports.now().toISOString(),
      });
      return;
    }
    waiting.attempts += 1;
    waiting.notBefore = this.ports.now().getTime() + retryDelayMs(waiting.attempts);
    this.ports.report(
      root,
      waiting.attempts === DELIVERY_ATTEMPTS
        ? `could not wake the holder of ${commitment.itemId} after ${waiting.attempts} attempts; ` +
            `raising delivery_failed and trying again every 15 minutes`
        : `could not wake the holder of ${commitment.itemId}; trying again later`,
    );
    if (waiting.attempts >= DELIVERY_ATTEMPTS) await this.noteDeliveries(root);
  }

  /** Records a delivered wake, or keeps it to be written again at the repository's next look. */
  private async record(
    key: string,
    root: string,
    payload: AgentCommitmentWokenEventPayload,
  ): Promise<void> {
    const recorded = await this.ports.record(root, payload).catch(() => "unavailable" as const);
    if (recorded === "unavailable") {
      if (!this.unrecorded.has(key))
        this.ports.report(root, `woke the holder of ${payload.itemId} but could not record it`);
      this.unrecorded.set(key, { root, payload });
      this.roots.add(root);
      return;
    }
    this.unrecorded.delete(key);
  }

  /** Keeps the owner's record of `root`'s wakes past the delivery bound, or removes it. */
  private async noteDeliveries(root: string): Promise<void> {
    const failed = [...this.undelivered.values()]
      .filter((each) => each.root === root && each.attempts >= DELIVERY_ATTEMPTS)
      .map((each) => each.commitment.itemId);
    if (failed.length === 0 && !this.undeliverable.has(root)) return;
    const noted = await this.ports
      .noteDeliveryFailed(root, failed, this.ports.now())
      .catch(() => false);
    if (!noted) this.ports.report(root, "could not write the record of undelivered wakes");
    if (failed.length === 0) this.undeliverable.delete(root);
    else this.undeliverable.add(root);
  }
}

/** Every session of `agentId` the hosted launch records keep, in any conversation. */
async function sessionsOfAgent(launches: string, agentId: string): Promise<string[]> {
  const file = await readPrivateJsonFile(launches, HOSTED_LAUNCH_FILE_BYTES);
  if (file.status !== "read") return [];
  const records = (file.value as { records?: unknown }).records;
  const sessions = (Array.isArray(records) ? records : [])
    .filter(isHostedLaunchRecord)
    .filter((record) => record.agentId === agentId)
    .map((record) => record.sessionId);
  return [...new Set(sessions)];
}

/**
 * The wake over `rooms`, or none when the resident was given no ports for it. A
 * holder runs a turn when any of its sessions does, as the room saw them.
 */
export function capturedWakeOver(
  rooms: Pick<RoomLink, "working" | "fromLervo"> & {
    readonly router: { readonly activity: Pick<SessionActivity, "running"> };
  },
  ports:
    (Omit<CapturedWakePorts, "deliver" | "running"> & { readonly launches: string }) | undefined,
): CapturedWake | undefined {
  if (ports === undefined) return undefined;
  const { launches, ...rest } = ports;
  const wake = new CapturedWake({
    ...rest,
    deliver: roomCommitmentDelivery(rooms, launches),
    running: async (agentId) =>
      rooms.router.activity.running(await sessionsOfAgent(launches, agentId)) !== null,
  });
  void wake.start();
  return wake;
}
