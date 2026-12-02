// Sent work on the room link (ADR-0698): when the store is asked what goes out, which delivery each
// decoder wrote last, and the proof that the provider has it.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import type { RoomDelivery } from "./room-delivery.js";
import { deliveryDigest } from "./room-envelope.js";
import type { Routed } from "./room-exchange.js";
import type { RoomRouter } from "./room-router.js";
import type { RoomSends } from "./room-send-desk.js";
import { SEND_DELIVERY } from "./room-send-plan.js";

/** How long a turn's answer waits for what the turn sends; later, the next answer carries it. */
const TURN_WAIT_MS = 2_000;
/** The longest time between two looks while something waits, so a stepped clock delays nothing. */
const LONGEST_WAIT_MS = 10 * 60 * 1000;
const RETRY_MS = 60 * 1000;
/** The shortest, so something that stays due never makes the core look without a pause. */
const SHORTEST_WAIT_MS = 30 * 1000;

/** What the store set off, as a turn's answer carries it. */
export interface SendOutput extends Routed {
  deliveries: RoomDelivery[];
}

export class RoomSendLink {
  /** Deliveries written through each decoder, by the digest of their text, until received. */
  private readonly written = new Map<string, Map<string, string>>();
  private timer: NodeJS.Timeout | undefined;
  private nextMs: number | null = 0;
  private looking = false;

  constructor(
    private readonly sends: RoomSends,
    private readonly router: Pick<RoomRouter, "sendOffers" | "sendLines" | "conversationOf">,
    private readonly track: (task: Promise<void>) => void,
    private readonly keep: (deliveries: readonly RoomDelivery[]) => void,
  ) {}

  /**
   * A decoder's output: another agent's command may have recorded a send when a tool ran, and a
   * hold may have ended meanwhile.
   */
  output(events: readonly HostedDecodedEvent[]): void {
    this.due(
      events.some((event) => event.kind === "item" && event.content.kind === "tool_activity"),
    );
  }

  /** Looks for what is due, when its time came or `asked`; at most one look at a time. */
  due(asked = true): void {
    if (this.looking || (!asked && (this.nextMs === null || Date.now() < this.nextMs))) return;
    this.looking = true;
    this.track(
      this.sends
        .take(null)
        .then(
          (taken) => {
            this.keep(this.router.sendOffers(taken.offers));
            this.wakeAt(taken.nextMs);
          },
          () => this.wakeAt(Date.now() + RETRY_MS),
        )
        .finally(() => {
          this.looking = false;
        }),
    );
  }

  /** What the end of a turn sends. It never rejects, and answers within its bound. */
  turnEnded(sessionId: string, agentId: string): Promise<SendOutput> {
    const workspaceId = this.router.conversationOf(sessionId);
    if (workspaceId === null) return Promise.resolve({ events: [], deliveries: [] });
    let late = false;
    const taken = this.sends.take({ agentId, workspaceId }).then(
      (result): SendOutput => {
        this.wakeAt(result.nextMs);
        const deliveries = this.router.sendOffers(result.offers);
        if (late) this.keep(deliveries);
        return { events: this.router.sendLines(sessionId, result.lines), deliveries };
      },
      (): SendOutput => {
        this.wakeAt(Date.now() + RETRY_MS);
        return { events: [], deliveries: [] };
      },
    );
    this.track(taken.then(() => undefined));
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<SendOutput>((resolve) => {
      timer = setTimeout(() => {
        late = true;
        resolve({ events: [], deliveries: [] });
      }, TURN_WAIT_MS);
      timer.unref();
    });
    return Promise.race([taken, limit]).finally(() => clearTimeout(timer));
  }

  /** The session host asked for a delivery's bytes, which proves nothing yet. */
  sent(decoderId: string, deliveryId: string, events: readonly HostedDecodedEvent[]): void {
    if (!SEND_DELIVERY.test(deliveryId)) return;
    for (const event of events)
      if (event.kind === "item" && event.content.kind === "user_message") {
        const written = this.written.get(decoderId) ?? new Map<string, string>();
        written.set(deliveryDigest(event.content.text), deliveryId);
        this.written.set(decoderId, written);
      }
  }

  /** The provider repeated `texts`: each delivery among them reached it. */
  received(decoderId: string, texts: readonly string[]): void {
    const written = this.written.get(decoderId);
    if (written === undefined) return;
    for (const text of texts) {
      const digest = deliveryDigest(text);
      const deliveryId = written.get(digest);
      if (deliveryId === undefined) continue;
      written.delete(digest);
      this.record(deliveryId);
    }
  }

  /** The decoder closed: what it wrote and the provider did not repeat stays. */
  closed(decoderId: string): void {
    this.written.delete(decoderId);
  }

  /** A turn the owner typed, not one a delivery carried, ends a loop's holds there. */
  ownerTurn(workspaceId: string | null, events: readonly HostedDecodedEvent[]): void {
    if (workspaceId === null) return;
    if (!events.some((event) => event.kind === "item" && event.content.kind === "user_message"))
      return;
    this.track(
      this.sends.ownerSpoke(workspaceId).then(
        () => this.due(),
        () => undefined,
      ),
    );
  }

  /** Removes a received delivery; a failed write is tried again, since the proof comes once. */
  private record(deliveryId: string): void {
    this.track(
      this.sends.received(deliveryId).then(
        () => this.due(),
        () => {
          setTimeout(() => this.record(deliveryId), RETRY_MS).unref();
        },
      ),
    );
  }

  /** Looks again when something is next due; nothing wakes while nothing waits. */
  private wakeAt(nextMs: number | null): void {
    clearTimeout(this.timer);
    this.nextMs = nextMs;
    if (nextMs === null) return;
    const wait = Math.min(LONGEST_WAIT_MS, Math.max(SHORTEST_WAIT_MS, nextMs - Date.now()));
    this.timer = setTimeout(() => this.due(), wait);
    this.timer.unref();
  }
}
