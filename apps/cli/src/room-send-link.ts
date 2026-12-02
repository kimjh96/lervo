// Sent work on the room link (ADR-0698): when the store is asked what may go, which answer carries
// it, and the proof that the provider has it. What waits here is a copy; the store keeps the work.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import { deliveryDigest, isDeliveredTurn } from "./room-envelope.js";
import type { Routed } from "./room-exchange.js";
import type { RoomSends, SendLine } from "./room-send-desk.js";
import type { SendOffer } from "./room-send-offers.js";
import type { SendRouting } from "./room-send-routing.js";
import { SEND_DELIVERY } from "./room-send-plan.js";

/** How long a turn's answer waits for what the turn sends; later, the next answer carries it. */
const TURN_WAIT_MS = 2_000;
/** The longest time between two looks while something waits, so a stepped clock delays nothing. */
const LONGEST_WAIT_MS = 10 * 60 * 1000;
const RETRY_MS = 60 * 1000;
/** The shortest time between two looks that no turn's end asks for. */
export const LOOK_GAP_MS = 5_000;
/** How long a look's answer may be carried. After that the recipient is looked for again. */
export const FRESH_MS = 60_000;

type Room = Pick<SendRouting, "deliveries" | "lines" | "conversationOf" | "busy" | "running">;

export class RoomSendLink {
  /** What an answer may carry now, one copy of each, from the last look. */
  private offers = new Map<string, SendOffer>();
  private lookedMs = Number.NEGATIVE_INFINITY;
  /** Looks under way; what they find may differ, so nothing is carried meanwhile. */
  private looks = 0;
  private timer: NodeJS.Timeout | undefined;
  private nextMs: number | null = 0;
  /** Lines of a turn's end whose answer did not wait for them, by session. */
  private readonly lateLines = new Map<string, readonly SendLine[]>();
  /** Lines an answer carries or will carry, so no turn's end repeats them. */
  private readonly shown = new Set<string>();

  constructor(
    private readonly sends: RoomSends,
    private readonly room: Room,
    private readonly track: (task: Promise<void>) => void,
    /** Loads the conversation of a session the room does not know yet. */
    private readonly load?: (sessionId: string) => Promise<RoomContext | null>,
  ) {}

  /**
   * A decoder's output: another agent's command may have recorded a send when a tool ran, a hold
   * may have ended, and what a look found too long ago is looked at again.
   */
  output(events: readonly HostedDecodedEvent[]): void {
    const tool = events.some(
      (event) => event.kind === "item" && event.content.kind === "tool_activity",
    );
    const due = this.nextMs !== null && Date.now() >= this.nextMs;
    if (tool || due || (this.offers.size > 0 && !this.fresh())) this.due();
  }

  /** Looks for what is due, at most once in the gap; a look asked for sooner waits for its end. */
  due(): void {
    const since = Date.now() - this.lookedMs;
    if (this.looks > 0 || since < LOOK_GAP_MS) this.wakeAt(Date.now() + LOOK_GAP_MS, true);
    else this.track(this.look(null).then(() => undefined));
  }

  private async look(
    turn: { readonly agentId: string; readonly workspaceId: string } | null,
  ): Promise<readonly SendLine[]> {
    this.looks += 1;
    this.lookedMs = Date.now();
    this.offers = new Map();
    try {
      const taken = await this.sends.take(turn, this.room);
      this.offers = new Map(taken.offers.map((offer) => [offer.deliveryId, offer]));
      this.lookedMs = Date.now();
      this.wakeAt(taken.nextMs);
      return taken.lines;
    } catch {
      this.wakeAt(Date.now() + RETRY_MS);
      return [];
    } finally {
      this.looks -= 1;
    }
  }

  private fresh(): boolean {
    return Date.now() - this.lookedMs < FRESH_MS;
  }

  /** What this answer carries of sent work, at most `room`; it is offered from now on. */
  carry(room: number): RoomDelivery[] {
    if (room <= 0 || this.looks > 0 || this.offers.size === 0 || !this.fresh()) return [];
    // A recipient whose turn began since the look gets its work in one batch after that turn.
    const offers = [...this.offers.values()]
      .filter((offer) => !this.room.busy(offer.sessions))
      .slice(0, room);
    if (offers.length === 0) return [];
    for (const offer of offers) this.offers.delete(offer.deliveryId);
    this.retried(() => this.sends.carried(offers.map((offer) => offer.deliveryId)));
    return this.room.deliveries(offers);
  }

  /** The lines of a session's earlier turn that its answer did not wait for. */
  late(sessionId: string): HostedDecodedEvent[] {
    const lines = this.lateLines.get(sessionId);
    if (lines === undefined) return [];
    this.lateLines.delete(sessionId);
    return this.lines(sessionId, lines);
  }

  /** What the end of a turn shows. It never rejects, and answers within its bound. */
  turnEnded(sessionId: string, agentId: string): Promise<Routed> {
    const workspaceId = this.room.conversationOf(sessionId);
    if (workspaceId === null) return Promise.resolve({ events: [], deliveries: [] });
    let late = false;
    const taken = this.look({ agentId, workspaceId }).then((all): Routed => {
      const lines = all.filter((line) => !this.shown.has(line.sendId));
      for (const line of lines) this.shown.add(line.sendId);
      if (!late) return { events: this.lines(sessionId, lines), deliveries: [] };
      if (lines.length > 0)
        this.lateLines.set(sessionId, [...(this.lateLines.get(sessionId) ?? []), ...lines]);
      return { events: [], deliveries: [] };
    });
    this.track(taken.then(() => undefined));
    let timer: NodeJS.Timeout | undefined;
    const limit = new Promise<Routed>((resolve) => {
      timer = setTimeout(() => {
        late = true;
        resolve({ events: [], deliveries: [] });
      }, TURN_WAIT_MS);
      timer.unref();
    });
    return Promise.race([taken, limit]).finally(() => clearTimeout(timer));
  }

  private lines(sessionId: string, lines: readonly SendLine[]): HostedDecodedEvent[] {
    if (lines.length === 0) return [];
    const sendIds = lines.map((line) => line.sendId);
    this.retried(() =>
      this.sends.told(sendIds).then(() => {
        for (const sendId of sendIds) this.shown.delete(sendId);
      }),
    );
    return this.room.lines(sessionId, lines);
  }

  /** The session host asked for a delivery's bytes, from which its hour without proof counts. */
  sent(deliveryId: string): void {
    if (SEND_DELIVERY.test(deliveryId)) this.retried(() => this.sends.written(deliveryId));
  }

  /** The provider of a session repeated `texts`: each saved delivery among them reached it. */
  received(sessionId: string | undefined, texts: readonly string[]): void {
    if (texts.length === 0) return;
    const digests = texts.map(deliveryDigest);
    this.retried(async () => {
      await this.sends.repeated(await this.conversation(sessionId), digests);
      if (this.nextMs !== null) this.due();
    });
  }

  private async conversation(sessionId: string | undefined): Promise<string | null> {
    if (sessionId === undefined) return null;
    const known = this.room.conversationOf(sessionId);
    if (known !== null || this.load === undefined) return known;
    return (await this.load(sessionId).catch(() => null))?.workspaceId ?? null;
  }

  /** A turn the owner typed, not one a delivery carried, ends a loop's holds there. */
  ownerTurn(workspaceId: string | null, events: readonly HostedDecodedEvent[]): void {
    if (workspaceId === null) return;
    // A turn Lervo delivered is never the owner's, even without its delivery.
    const spoke = (event: HostedDecodedEvent) =>
      event.kind === "item" &&
      event.content.kind === "user_message" &&
      !isDeliveredTurn(event.content.text);
    if (!events.some(spoke)) return;
    this.track(
      this.sends.ownerSpoke(workspaceId).then(
        () => this.due(),
        () => undefined,
      ),
    );
  }

  /** Writes to the store off the path; a write that fails is tried again, since it comes once. */
  private retried(write: () => Promise<void>): void {
    this.track(
      write().catch(() => {
        setTimeout(() => this.retried(write), RETRY_MS).unref();
      }),
    );
  }

  /** Looks again when something is next due; nothing wakes while nothing waits. */
  private wakeAt(nextMs: number | null, sooner = false): void {
    if (sooner && this.nextMs !== null && this.nextMs > Date.now() && this.nextMs < (nextMs ?? 0))
      return;
    clearTimeout(this.timer);
    this.nextMs = nextMs;
    if (nextMs === null) return;
    const wait = Math.min(LONGEST_WAIT_MS, Math.max(LOOK_GAP_MS, nextMs - Date.now()));
    this.timer = setTimeout(() => this.due(), wait);
    this.timer.unref();
  }
}
