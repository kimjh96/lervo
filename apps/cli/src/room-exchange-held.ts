// The deliveries the exchange holds instead of dropping (Lervo ADE rooms, "Bounds"): over its
// window, or between the agents of a stopped loop. Each stays pending in the routing state, with
// its mention recorded and its answer owed, so it outlives the process. Its text stays in this
// process's memory; a process that starts reads it back from the sender's transcript. A recipient
// gets everything it may receive as one batch, newest first, each message marked with how long it
// was held, as a busy agent's waited messages go (#734).
import type { RoomDelivery } from "./room-delivery.js";
import { deliveryDigest, envelopeText, type RoomTurn } from "./room-envelope.js";
import type { ExchangeBudget } from "./room-exchange-budget.js";
import {
  EXCHANGE_HELD_LIMIT,
  EXCHANGE_HELD_PER_RECIPIENT,
  type ExchangeHold,
} from "./room-exchange-state.js";
import type { HeldDelivery } from "./room-held.js";
import { LERVO_SENDER, lervoTurn } from "./room-lervo-turn.js";
import type { PendingDelivery } from "./room-routing-state.js";
import type { RoomRoutingStore } from "./room-routing-store.js";
import { buildWaited } from "./room-waited-batch.js";

/** Reads a held message back from its sender's transcript, or null when it cannot. */
export type ReadHeldMessage = (hold: ExchangeHold) => Promise<string | null>;

/** Why held deliveries went out: the window slid, the owner spoke, or a decider resumed. */
export type ReleaseTrigger = "window" | "owner" | "resume";

/** One batch a recipient received, as the records say it. */
export interface ReleasedBatch {
  readonly repositoryRoot: string | undefined;
  readonly workspaceId: string;
  readonly toAgentId: string;
  readonly released: number;
  readonly counted: number;
  readonly oldestHeldMs: number;
  readonly trigger: ReleaseTrigger;
}

const recipientKey = (hold: ExchangeHold) => `${hold.workspaceId}\u0000${hold.agentId}`;

export class ExchangeHeldQueue {
  /** The text of each delivery this process held, by delivery. */
  private readonly texts = new Map<string, string>();
  /** Why the next release of a conversation happens, when not because the window slid. */
  private readonly triggers = new Map<string, ReleaseTrigger>();
  private releasing: Promise<RoomDelivery[]> | null = null;

  constructor(
    private readonly now: () => number,
    private readonly newId: () => string,
    private readonly routing: RoomRoutingStore,
    private readonly budget: ExchangeBudget,
    private readonly recentOf: (workspaceId: string) => readonly RoomTurn[],
    private readonly released: (batch: ReleasedBatch) => void,
    private readMessage: ReadHeldMessage | undefined = undefined,
  ) {}

  /** How a process reads a held message back after a restart. */
  readWith(read: ReadHeldMessage): void {
    this.readMessage = read;
  }

  /**
   * Makes room for one more held delivery for `hold`'s recipient, and answers whether the
   * recipient's oldest were merged into a count to make it: past the recipient's bound, or the
   * bound of every recipient's, where the recipient with the most gives way. Nothing is dropped.
   */
  makeRoom(hold: ExchangeHold): boolean {
    const all = this.routing.exchangeHeld();
    const mine = all.filter((pending) => recipientKey(pending.exchange!) === recipientKey(hold));
    let coalesced = this.coalesce(mine, EXCHANGE_HELD_PER_RECIPIENT - 1);
    if (all.length - coalesced >= EXCHANGE_HELD_LIMIT) {
      const groups = new Map<string, PendingDelivery[]>();
      for (const pending of this.routing.exchangeHeld()) {
        const key = recipientKey(pending.exchange!);
        groups.set(key, [...(groups.get(key) ?? []), pending]);
      }
      const largest = [...groups.values()].toSorted((a, b) => b.length - a.length)[0] ?? [];
      coalesced += this.coalesce(largest, Math.max(0, largest.length - EXCHANGE_HELD_LIMIT / 8));
    }
    return coalesced > 0;
  }

  /** Merges `held` (oldest first) down to `keep` entries; answers how many it merged. */
  private coalesce(held: readonly PendingDelivery[], keep: number): number {
    const merged = held.slice(0, Math.max(0, held.length - keep));
    const first = merged[0]?.exchange;
    if (first === undefined) return 0;
    for (const pending of merged) this.texts.delete(pending.deliveryId);
    this.routing.exchange({
      kind: "exchange_counted",
      deliveryIds: merged.map((pending) => pending.deliveryId),
      counted: {
        workspaceId: first.workspaceId,
        agentId: first.agentId,
        count: merged.length,
        senders: [...new Set(merged.map((pending) => pending.from))],
        oldestAtMs: Math.min(...merged.map((pending) => pending.atMs)),
      },
    });
    return merged.length;
  }

  /** Keeps the text of a delivery the routing state now holds as the exchange's. */
  keep(delivery: RoomDelivery): void {
    this.texts.set(delivery.deliveryId, delivery.text);
  }

  /** Messages waiting in a conversation: held in full, and counted. */
  waiting(workspaceId: string): number {
    const counted = this.routing
      .allCounted()
      .filter((item) => item.workspaceId === workspaceId)
      .reduce((sum, item) => sum + item.count, 0);
    return this.routing.exchangeHeld(workspaceId).length + counted;
  }

  /** The next release of the conversation happens because of `trigger`. */
  resumed(workspaceId: string, trigger: Exclude<ReleaseTrigger, "window">): void {
    this.triggers.set(workspaceId, trigger);
  }

  /**
   * The batches due now, one per recipient: what its window takes and no stopped loop keeps.
   * One release runs at a time, so a delivery is never released twice.
   */
  due(): Promise<RoomDelivery[]> {
    this.releasing ??= this.release().finally(() => {
      this.releasing = null;
    });
    return this.releasing;
  }

  private async release(): Promise<RoomDelivery[]> {
    const groups = new Map<string, PendingDelivery[]>();
    for (const pending of this.routing.exchangeHeld()) {
      const hold = pending.exchange!;
      if (!this.free(pending, hold)) continue;
      const key = recipientKey(hold);
      groups.set(key, [...(groups.get(key) ?? []), pending]);
    }
    const out: RoomDelivery[] = [];
    for (const held of groups.values()) {
      const hold = held[0]!.exchange!;
      if (this.budget.room(hold.workspaceId) < 1) continue;
      this.budget.released(hold.workspaceId);
      out.push(...(await this.batch(held)));
    }
    for (const pending of groups.values()) this.triggers.delete(pending[0]!.exchange!.workspaceId);
    return out;
  }

  /** Whether a held delivery may go: its loop, if it was held for one, no longer stands. */
  private free(pending: PendingDelivery, hold: ExchangeHold): boolean {
    const stop = this.routing.stopOf(hold.workspaceId);
    return (
      stop === undefined ||
      !stop.agents.includes(hold.fromAgentId) ||
      !stop.agents.includes(hold.agentId)
    );
  }

  /** The one batch of a recipient's held deliveries (oldest first), and Lervo's line for any lost. */
  private async batch(held: readonly PendingDelivery[]): Promise<RoomDelivery[]> {
    const hold = held[0]!.exchange!;
    const sessionId =
      held.findLast((pending) => pending.exchange?.toSessionId !== undefined)?.exchange
        ?.toSessionId ??
      this.routing.lastWorked(hold.workspaceId, hold.agentId) ??
      null;
    const read: HeldDelivery[] = [];
    const lost: PendingDelivery[] = [];
    for (const pending of held) {
      const text = await this.textOf(pending);
      if (text === null) lost.push(pending);
      else
        read.push({
          delivery: {
            deliveryId: pending.deliveryId,
            workspaceId: hold.workspaceId,
            agentId: hold.agentId,
            sessionId,
            text,
          },
          heldAtMs: pending.atMs,
        });
    }
    const counted = this.routing.counted(hold.workspaceId, hold.agentId);
    if (counted !== undefined)
      this.routing.exchange({
        kind: "exchange_uncounted",
        workspaceId: hold.workspaceId,
        agentId: hold.agentId,
      });
    const out: RoomDelivery[] = [];
    if (read.length > 0) out.push(this.made(read, hold, sessionId, counted));
    if (lost.length > 0) out.push(this.lostLine(lost, hold, sessionId));
    const oldest = Math.min(...held.map((pending) => pending.atMs));
    this.released({
      repositoryRoot: held[0]!.mention?.repositoryRoot,
      workspaceId: hold.workspaceId,
      toAgentId: hold.agentId,
      released: held.length,
      counted: counted?.count ?? 0,
      oldestHeldMs: Math.max(0, this.now() - oldest),
      trigger: this.triggers.get(hold.workspaceId) ?? "window",
    });
    return out;
  }

  private made(
    read: readonly HeldDelivery[],
    hold: ExchangeHold,
    sessionId: string | null,
    counted: { count: number; senders: readonly string[] } | undefined,
  ): RoomDelivery {
    const built = buildWaited(read, [], this.recentOf(hold.workspaceId), this.now(), false, {
      held: counted === undefined ? {} : { counted },
    });
    const members = built.members.map((id) => this.routing.pending(id));
    this.routing.exchange({ kind: "exchange_batched", deliveryIds: built.members });
    for (const id of built.members) this.texts.delete(id);
    const deliveryId = this.newId();
    const newest = read.at(-1)!;
    this.routing.made({
      deliveryId,
      depth: Math.max(0, ...members.map((item) => item?.depth ?? 0)),
      from: members.at(0)?.from ?? "",
      digest: deliveryDigest(built.text),
      members: built.members,
      ...(members.every((item) => item?.progress === true) ? { progress: true as const } : {}),
    });
    return { ...newest.delivery, deliveryId, text: built.text };
  }

  /** The text of a held delivery: this process's, or the sender's message read back. */
  private async textOf(pending: PendingDelivery): Promise<string | null> {
    const kept = this.texts.get(pending.deliveryId);
    if (kept !== undefined) return kept;
    const hold = pending.exchange!;
    const message = await this.readMessage?.(hold).catch(() => null);
    if (message === undefined || message === null) return null;
    return envelopeText({
      from: pending.from,
      role: hold.fromRole,
      message,
      recent: [],
      reason: hold.kind,
    });
  }

  /** Lervo's line for held messages whose text no one could read back, naming each sender. */
  private lostLine(
    lost: readonly PendingDelivery[],
    hold: ExchangeHold,
    sessionId: string | null,
  ): RoomDelivery {
    this.routing.exchange({
      kind: "exchange_batched",
      deliveryIds: lost.map((pending) => pending.deliveryId),
    });
    for (const pending of lost) this.routing.take(pending.deliveryId);
    const deliveryId = this.newId();
    this.routing.made({ deliveryId, depth: 0, from: LERVO_SENDER });
    const named = lost.map(
      (pending) =>
        `${pending.from} (held at ${new Date(pending.atMs).toISOString().slice(11, 19)}Z)`,
    );
    const turn = lervoTurn({
      deliveryId,
      workspaceId: hold.workspaceId,
      agentId: hold.agentId,
      sessionId: sessionId ?? "",
      message: `Lervo held ${lost.length === 1 ? "a message" : `${lost.length} messages`} for you at the exchange budget and restarted before sending ${lost.length === 1 ? "it" : "them"}; ${lost.length === 1 ? "its" : "their"} text could not be read back from the sender's transcript: ${named.join(", ")}. Ask for what you need.`,
    });
    return { ...turn, sessionId };
  }
}
