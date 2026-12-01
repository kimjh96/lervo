// The deliveries a busy session's turn holds back (Lervo ADE rooms, "Turns that waited, and anchors
// that moved"): each turn made for a session whose turn runs waits here, and they all go to it as
// one batch when that turn ends. The text stays in this process's memory; the routing state keeps
// each delivery as pending, without text, as it keeps any delivery not handed over yet.
import type { RoomDelivery } from "./room-delivery.js";
import { ROUTING_HELD_LIMIT } from "./room-routing-state.js";

/** One held delivery, and when it was held, which is when its sender's turn ended. */
export interface HeldDelivery {
  readonly delivery: RoomDelivery;
  readonly heldAtMs: number;
}

/** The most deliveries one session holds; one more releases what it holds at once. */
export const HELD_PER_SESSION = 64;
/** The most deliveries held at once across sessions, as the routing state keeps them. */
const HELD_TOTAL = ROUTING_HELD_LIMIT;

export class HeldDeliveries {
  private readonly held = new Map<string, HeldDelivery[]>();
  /** Sessions whose batch is being built: what arrives meanwhile joins it. */
  private readonly releasing = new Set<string>();

  /** Holds `delivery` for `sessionId`; false when the session holds as many as it may. */
  hold(sessionId: string, delivery: RoomDelivery, atMs: number): boolean {
    const held = this.held.get(sessionId) ?? [];
    if (held.length >= HELD_PER_SESSION) return false;
    if (this.count() >= HELD_TOTAL) return false;
    held.push({ delivery, heldAtMs: atMs });
    this.held.set(sessionId, held);
    return true;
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

  holds(sessionId: string): boolean {
    return (this.held.get(sessionId)?.length ?? 0) > 0;
  }

  /** Whether the session's batch is being built, so a new delivery joins it. */
  isReleasing(sessionId: string): boolean {
    return this.releasing.has(sessionId);
  }

  /** The batch of `sessionId` starts to be built; deliveries made meanwhile are held for it. */
  beginRelease(sessionId: string): void {
    this.releasing.add(sessionId);
  }

  /** What `sessionId` holds now, oldest first, which it keeps holding. */
  peek(sessionId: string): HeldDelivery[] {
    return [...(this.held.get(sessionId) ?? [])];
  }

  /** Everything `sessionId` holds, oldest first, which it holds no longer; its release ends. */
  take(sessionId: string): HeldDelivery[] {
    const held = this.held.get(sessionId) ?? [];
    this.held.delete(sessionId);
    this.releasing.delete(sessionId);
    return held;
  }

  /** The sessions that hold deliveries and are not being released. */
  sessions(): string[] {
    return [...this.held.keys()].filter((sessionId) => !this.releasing.has(sessionId));
  }
}
