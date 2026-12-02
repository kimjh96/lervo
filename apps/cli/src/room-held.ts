// The deliveries a room holds back (Lervo ADE rooms, "A busy agent" and "Bounds"): for a session
// whose turn runs, over the exchange's window, or between a stopped loop's agents. One store and
// one bound for every reason. The text stays in this process's memory; the routing state keeps
// each delivery as pending and marked held, without text, so a process that starts reads it back.
import type { RoomDelivery } from "./room-delivery.js";
import { COUNTED_MENTIONS } from "./room-exchange-state.js";
import { type HeldFor, ROUTING_HELD_LIMIT } from "./room-routing-state.js";
import type { RoomRoutingStore } from "./room-routing-store.js";

/** One held delivery, when it was held, and why. */
export interface HeldDelivery {
  readonly delivery: RoomDelivery;
  readonly heldAtMs: number;
  /** When its message was sent, when that is known. */
  readonly sentAtMs?: number;
  readonly held?: HeldFor;
}

/** The most deliveries one recipient keeps in full; past it, its oldest merge into a count. */
export const HELD_PER_SESSION = 64;
/** The most deliveries held at once across recipients, as the routing state keeps them. */
const HELD_TOTAL = ROUTING_HELD_LIMIT;

/** Where held deliveries wait: the recipient's session, or its agent when it has none and joins. */
export const heldKey = (held: Pick<HeldFor, "sessionId" | "workspaceId" | "agentId">): string =>
  held.sessionId ?? `join:${held.workspaceId}:${held.agentId}`;

const repositoryOf = (
  pending: readonly ({ mention?: { repositoryRoot: string } } | undefined)[],
) => {
  const root = pending.find((item) => item?.mention !== undefined)?.mention?.repositoryRoot;
  return root === undefined ? {} : { repositoryRoot: root };
};

export class HeldStore {
  private readonly held = new Map<string, HeldDelivery[]>();
  /** Keys whose batch is being built: what arrives meanwhile joins it. */
  private readonly releasing = new Set<string>();

  constructor(private readonly routing: RoomRoutingStore) {}

  /**
   * Holds `delivery` for `held`'s recipient, and answers whether older deliveries merged into a
   * count to make room: the recipient's oldest at its bound, or the most-holding recipient's at
   * the bound of all. A delivery is never refused, and never released early to make room.
   */
  hold(delivery: RoomDelivery, held: HeldFor, atMs: number): boolean {
    const key = heldKey(held);
    let merged = this.merge(key, (this.held.get(key)?.length ?? 0) - (HELD_PER_SESSION - 1));
    if (this.count() >= HELD_TOTAL) {
      const [largest] = [...this.held.entries()].toSorted((a, b) => b[1].length - a[1].length);
      if (largest !== undefined) merged += this.merge(largest[0], Math.ceil(largest[1].length / 2));
    }
    this.keep({ delivery, heldAtMs: atMs, held });
    this.routing.held(delivery.deliveryId, held);
    return merged > 0;
  }

  /** Takes up a delivery an ended process held, once its text is known again. */
  adopt(entry: HeldDelivery & { readonly held: HeldFor }): void {
    this.keep(entry);
    this.routing.held(entry.delivery.deliveryId, entry.held);
  }

  private keep(entry: HeldDelivery & { readonly held: HeldFor }): void {
    const key = heldKey(entry.held);
    const sentAtMs = this.routing.pending(entry.delivery.deliveryId)?.sentAtMs;
    const kept = sentAtMs === undefined ? entry : { ...entry, sentAtMs };
    this.held.set(key, [...(this.held.get(key) ?? []), kept]);
  }

  /** Merges the `count` oldest of `key` into its recipient's count; answers how many merged. */
  private merge(key: string, count: number): number {
    const held = this.held.get(key) ?? [];
    const merged = held.slice(0, Math.max(0, count));
    const first = merged[0]?.held;
    if (first === undefined) return 0;
    this.held.set(key, held.slice(merged.length));
    const pending = merged.map((entry) => this.routing.pending(entry.delivery.deliveryId));
    this.routing.holding({
      kind: "held_counted",
      deliveryIds: merged.map((entry) => entry.delivery.deliveryId),
      counted: {
        workspaceId: first.workspaceId,
        agentId: first.agentId,
        count: merged.length,
        senders: [...new Set(pending.flatMap((item) => (item === undefined ? [] : [item.from])))],
        oldestAtMs: Math.min(...merged.map((entry) => entry.heldAtMs)),
        ...repositoryOf(pending),
        // Their mentions close with the batch that counts them.
        mentions: pending
          .flatMap((item) =>
            item?.mention === undefined
              ? []
              : [{ deliveryId: item.deliveryId, depth: item.depth, mention: item.mention }],
          )
          .slice(-COUNTED_MENTIONS),
      },
    });
    return merged.length;
  }

  /** Whether this process holds the delivery, so its text is still here. */
  has(deliveryId: string): boolean {
    return [...this.held.values()].some((held) =>
      held.some((item) => item.delivery.deliveryId === deliveryId),
    );
  }

  private count(): number {
    let count = 0;
    for (const held of this.held.values()) count += held.length;
    return count;
  }

  holds(key: string): boolean {
    return (this.held.get(key)?.length ?? 0) > 0;
  }

  /** Whether the key's batch is being built, so a new delivery joins it. */
  isReleasing(key: string): boolean {
    return this.releasing.has(key);
  }

  /** The batch of `key` starts to be built; deliveries made meanwhile are held for it. */
  beginRelease(key: string): void {
    this.releasing.add(key);
  }

  /** What `key` holds now, oldest first, which it keeps holding. */
  peek(key: string): HeldDelivery[] {
    return [...(this.held.get(key) ?? [])];
  }

  /** What `key` holds that `goes`, oldest first, which it holds no longer; its release ends. */
  take(key: string, goes: (entry: HeldDelivery) => boolean = () => true): HeldDelivery[] {
    const held = this.held.get(key) ?? [];
    const taken = held.filter(goes);
    const kept = held.filter((entry) => !goes(entry));
    if (kept.length === 0) this.held.delete(key);
    else this.held.set(key, kept);
    this.releasing.delete(key);
    return taken;
  }

  /** The keys that hold deliveries and are not being released. */
  keys(): string[] {
    return [...this.held.keys()].filter((key) => !this.releasing.has(key));
  }

  /** Messages waiting in a conversation for another reason than a running turn, and counted. */
  waiting(workspaceId: string): number {
    let held = 0;
    for (const entries of this.held.values())
      for (const entry of entries)
        if (entry.held?.workspaceId === workspaceId && (entry.held.reason ?? "busy") !== "busy")
          held += 1;
    const counted = this.routing
      .allCounted()
      .filter((item) => item.workspaceId === workspaceId)
      .reduce((sum, item) => sum + item.count, 0);
    return held + counted;
  }
}
