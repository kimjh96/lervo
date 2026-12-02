// The owner's messages on their way to an agent (ADR-0700): each is recorded once, and kept until a
// turn of its session ended after it. One that a stopped core or an ended session left, and that no
// transcript shows its agent got, calls nobody and is shown to the owner with its words.
import type { RoomContext } from "./room-delivery.js";
import type { WorkArrival, WorkArrivals } from "./work-arrivals.js";
import type { OwnerMessage } from "./work-room.js";

export interface OwnerMessagePorts {
  /** Absent, messages are kept in memory alone. */
  readonly arrivals?: Pick<WorkArrivals, "left" | "keep" | "settled" | "unsure"> | undefined;
  newItemId(): string;
  contextOf(sessionId: string): Promise<RoomContext | null>;
  /** Records the message, once. */
  record(
    context: RoomContext,
    sessionId: string,
    busy: boolean,
    message: OwnerMessage,
  ): Promise<void>;
  /** The message's record calls nobody by itself. */
  notGiven(context: RoomContext, messageId: string): Promise<void>;
  /** Whether the session's transcript shows the message. */
  given(arrival: WorkArrival): Promise<boolean>;
  /** Nobody knows whether its agent got it. */
  unsure(arrival: WorkArrival): void;
  unrecorded(arrival: WorkArrival): void;
}

/** The records of this repository are not active: there are none to write, now or later. */
export const isInactive = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === "work_inactive";

export class OwnerMessages {
  /** The recorded messages of each session, until a turn of it ended after them. */
  private readonly written = new Map<string, WorkArrival[]>();
  private looked = false;
  /** Messages the app told of in this process: what it says comes before any judgement. */
  private readonly told = new Set<string>();

  constructor(private readonly ports: OwnerMessagePorts) {}

  /** Keeps a message that came; answers it once it is on disk. */
  async keep(
    message: Omit<WorkArrival, "itemId" | "unsure">,
    itemId = this.ports.newItemId(),
  ): Promise<WorkArrival> {
    this.told.add(itemId);
    await this.ports.arrivals?.keep({ ...message, itemId });
    return { ...message, itemId };
  }

  /** Its record is written. */
  recorded(arrival: WorkArrival): void {
    if (this.ports.arrivals === undefined) return;
    const { sessionId } = arrival;
    this.written.set(sessionId, [...(this.written.get(sessionId) ?? []), arrival]);
  }

  /** There is no record to write for it. */
  async dropped({ itemId }: WorkArrival): Promise<void> {
    await this.ports.arrivals?.settled([itemId]);
  }

  /** The app says how a message went, by its number. */
  async reported(
    sessionId: string,
    itemId: string,
    outcome: "written" | "returned" | "unknown",
  ): Promise<void> {
    this.told.add(itemId);
    const written = this.written.get(sessionId) ?? [];
    const arrival =
      written.find((item) => item.itemId === itemId) ??
      (await this.ports.arrivals?.left)?.find((item) => item.itemId === itemId);
    this.written.set(
      sessionId,
      written.filter((item) => item.itemId !== itemId),
    );
    if (outcome !== "unknown") return this.ports.arrivals?.settled([itemId]);
    await this.ports.arrivals?.unsure(itemId);
    if (arrival !== undefined) this.ports.unsure(arrival);
  }

  /** A turn of the session ended: what was recorded for it before is with its agent. */
  async turnEnded(sessionId: string): Promise<void> {
    const written = this.take(sessionId);
    if (written.length > 0) await this.ports.arrivals?.settled(written.map((item) => item.itemId));
  }

  /** The session's process ended, maybe before it read them. */
  async exited(sessionId: string): Promise<void> {
    for (const arrival of this.take(sessionId)) await this.settle(arrival, false);
  }

  private take(sessionId: string): readonly WorkArrival[] {
    const written = this.written.get(sessionId) ?? [];
    this.written.delete(sessionId);
    return written;
  }

  /** What a core before this one left, once. `running`: sessions whose turn runs, or may run. */
  async lookAtLeft(running: readonly string[]): Promise<void> {
    if (this.looked || this.ports.arrivals === undefined) return;
    this.looked = true;
    for (const arrival of await this.ports.arrivals.left)
      if (!this.told.has(arrival.itemId))
        await this.settle(arrival, running.includes(arrival.sessionId));
  }

  private async settle(arrival: WorkArrival, runs: boolean): Promise<void> {
    try {
      await this.settleNow(arrival, runs);
    } catch (error) {
      if (isInactive(error)) await this.dropped(arrival);
      else this.ports.unrecorded(arrival);
    }
  }

  private async settleNow(arrival: WorkArrival, runs: boolean): Promise<void> {
    const { sessionId, busy, itemId, saidAt } = arrival;
    const context = await this.ports.contextOf(sessionId);
    // Not an agent's conversation, or one that is gone: there is nobody to record it for.
    if (context === null) return this.dropped(arrival);
    if (arrival.unsure === true) return this.ports.unsure(arrival);
    await this.ports.record(context, sessionId, busy, { itemId, saidAt });
    if (runs) return this.recorded(arrival);
    if (await this.ports.given(arrival).catch(() => false)) return this.dropped(arrival);
    await this.ports.notGiven(context, itemId);
    await this.ports.arrivals?.unsure(itemId);
    this.ports.unsure(arrival);
  }
}
