// The owner's messages on their way to an agent (ADR-0700): each is recorded once, and kept until
// its session's transcript shows its agent read it. Its words written to the agent's input are not
// that: a process may end before it reads them (pli_dc4b6f0c). One that a stopped core or an ended
// session left, and that no transcript shows its agent got, calls nobody and is shown to the owner
// with its words.
import type { RoomContext } from "./room-delivery.js";
import type { WorkArrival, WorkArrivals } from "./work-arrivals.js";
import type { MessageRead, OwnerMessage } from "./work-room.js";

/**
 * What a session's transcript shows of a message. `shown`: its agent read it. `answered`: it read it
 * before it said the last words of the turn asked about, so that turn's answer came after it
 * (ADR-1085); a message that began the next turn is only shown.
 */
export type MessageShown = "absent" | "shown" | "answered";

export interface OwnerMessagePorts {
  /** Absent, messages are kept in memory alone. */
  readonly arrivals?:
    Pick<WorkArrivals, "left" | "leftUnread" | "keep" | "settled" | "unsure" | "later"> | undefined;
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
  notGiven(context: RoomContext, messageId: string, read: MessageRead): Promise<void>;
  /**
   * What the session's transcript shows of the message, for the turn that ended with `lastWords`;
   * null when there is none Lervo can read.
   */
  given(arrival: WorkArrival, lastWords: string | null): Promise<MessageShown | null>;
  /** Nobody knows whether its agent got it. */
  unsure(arrival: WorkArrival): void;
  /** Its record could not be written, for `error`; it stays on disk for the next start. */
  unrecorded(arrival: WorkArrival, error: unknown): void;
}

/** The records of this repository are not active: there are none to write, now or later. */
export const isInactive = (error: unknown): boolean =>
  (error as { code?: unknown } | null)?.code === "work_inactive";

/** An agent in a conversation. */
export const keyOf = ({ agentId, workspaceId }: { agentId: string; workspaceId: string }): string =>
  `${agentId}\0${workspaceId}`;

/** The most characters of a message a line shows; the link takes no value past 256. */
const SHOWN_CHARACTERS = 160;

/** The beginning of a message, cut between words, or between characters when it has no words. */
export function beginning(text: string): string {
  const all = [...text.trim()];
  if (all.length <= SHOWN_CHARACTERS) return all.join("");
  const cut = all.slice(0, SHOWN_CHARACTERS - 1).join("");
  const word = /^[\s\S]*\S(?=\s+\S*$)/u.exec(cut)?.[0] ?? "";
  return `${word.length > cut.length / 2 ? word : cut.trimEnd()}…`;
}

export class OwnerMessages {
  /** The messages of this process that are not settled, by their session, in the order they came. */
  private readonly open = new Map<string, string>();
  /** The ones whose record could not be written. */
  private readonly failed = new Set<string>();
  /** The recorded messages of each session, until its transcript shows them. */
  private readonly written = new Map<string, WorkArrival[]>();
  /** Those read before a pause of the turn that still runs, until that turn ends (ADR-1076). */
  private readonly readBeforePause = new Map<string, readonly WorkArrival[]>();
  /** The sessions whose turn the app said runs, or may run, once it said so. */
  private runs: ReadonlySet<string> | null = null;
  /** What a core before this one left, which the app said it wrote before it said whose turn runs. */
  private readonly heard = new Map<string, RoomContext>();
  /** What the owner did after a message, as this process saw it: newer than what was read at start. */
  private readonly marks = new Map<string, "message" | "stop">();
  /** Sessions the owner wrote to: what they were shown there before is answered. */
  private readonly answered = new Set<string>();
  /** Messages the app told of in this process: what it says comes before any judgement. */
  private readonly told = new Set<string>();

  constructor(private readonly ports: OwnerMessagePorts) {}

  /** Keeps a message that came; answers it once it is on disk. */
  async keep(
    message: Omit<WorkArrival, "itemId" | "unsure" | "later">,
    itemId = this.ports.newItemId(),
  ): Promise<WorkArrival> {
    this.told.add(itemId);
    this.answered.add(message.sessionId);
    if (this.ports.arrivals !== undefined) this.open.set(itemId, message.sessionId);
    await this.ports.arrivals?.keep({ ...message, itemId });
    return { ...message, itemId };
  }

  /** What came before this moment: a later stop or message is later than these. */
  before(): ReadonlyMap<string, string> {
    return new Map(this.open);
  }

  /**
   * The owner stopped the agent `key` or wrote to it, after what came `before`: kept on disk before
   * the stop or the message is recorded, so that none of those undoes it at a later start. Answers
   * whether it was kept.
   */
  async later(
    before: ReadonlyMap<string, string>,
    key: string,
    what: "message" | "stop",
  ): Promise<boolean> {
    const { arrivals } = this.ports;
    if (arrivals === undefined) return true;
    const all = new Map(before);
    for (const { itemId, sessionId } of await arrivals.left) all.set(itemId, sessionId);
    const of = new Set<string>();
    for (const [itemId, sessionId] of all) if (await this.isOf(sessionId, key)) of.add(itemId);
    // Messages a core before this one left may be among them, unmarked.
    if (arrivals.leftUnread) return false;
    for (const itemId of of) if (this.marks.get(itemId) !== "message") this.marks.set(itemId, what);
    if (of.size === 0) return true;
    return arrivals.later(of, what).then(
      () => true,
      () => false,
    );
  }

  private async isOf(sessionId: string, key: string): Promise<boolean> {
    try {
      const context = await this.ports.contextOf(sessionId);
      return context !== null && keyOf(context) === key;
    } catch {
      // It may be: then it must not undo what came later.
      return true;
    }
  }

  /** Its record could not be written, so it waits for the next start. */
  unrecorded({ itemId }: WorkArrival): void {
    this.failed.add(itemId);
  }

  /** Its record is written. */
  recorded(arrival: WorkArrival): void {
    if (this.ports.arrivals === undefined) return;
    const { sessionId } = arrival;
    this.written.set(sessionId, [...(this.written.get(sessionId) ?? []), arrival]);
  }

  /** There is no record to write for it. */
  dropped({ itemId }: WorkArrival): Promise<void> {
    return this.settled([itemId]);
  }

  private async settled(itemIds: readonly string[]): Promise<void> {
    for (const itemId of itemIds) this.open.delete(itemId);
    await this.ports.arrivals?.settled(itemIds);
  }

  /** The app says how a message went, by its number. */
  async reported(
    sessionId: string,
    itemId: string,
    outcome: "written" | "returned" | "unknown",
  ): Promise<void> {
    this.told.add(itemId);
    const written = this.written.get(sessionId) ?? [];
    const mine = written.find((item) => item.itemId === itemId);
    const left = (await this.ports.arrivals?.left)?.find((item) => item.itemId === itemId);
    // A core before this one may not have written its record, though it marked the message unsure:
    // its words are on their way, so it is recorded now, by its number and so once, or kept for a
    // later start.
    if (outcome === "written" && mine === undefined && left !== undefined)
      return this.recordWritten(left);
    // Written to the agent's input is not read by it: the transcript says that, at a turn's end.
    if (outcome === "written") return;
    const arrival = mine ?? left;
    this.written.set(
      sessionId,
      written.filter((item) => item.itemId !== itemId),
    );
    if (outcome === "returned") return this.settled([itemId]);
    await this.ports.arrivals?.unsure(itemId);
    if (arrival !== undefined) this.ports.unsure(arrival);
  }

  /**
   * A turn of the session ended: what its transcript shows is with its agent. The rest waits for a
   * later turn's end, or for its process to end, when nobody is given it. Without a transcript Lervo
   * can read, as of a provider that keeps none, the turn's end is all there is to go by, and it
   * stands for the message, as it did before transcripts were read. Answers the messages the turn,
   * which ended with `lastWords`, answered; one no transcript shows is not known to be.
   */
  async turnEnded(sessionId: string, lastWords: string | null): Promise<readonly string[]> {
    const before = this.readBeforePause.get(sessionId) ?? [];
    this.readBeforePause.delete(sessionId);
    const answered: string[] = [];
    for (const arrival of before)
      if ((await this.shown(arrival, lastWords)) === "answered") answered.push(arrival.itemId);
    const read = await this.settleRead(sessionId, lastWords);
    return [...answered, ...read.flatMap((item) => (item.answered ? [item.arrival.itemId] : []))];
  }

  /**
   * The turn stopped at a pause and goes on (ADR-1076). What its agent read is with it, so an exit
   * for the restart loses nothing; whether the turn answered it shows only when the turn ends.
   */
  async turnPaused(sessionId: string): Promise<void> {
    const read = await this.settleRead(sessionId, null);
    if (read.length === 0) return;
    const before = this.readBeforePause.get(sessionId) ?? [];
    this.readBeforePause.set(sessionId, [...before, ...read.map(({ arrival }) => arrival)]);
  }

  private shown(arrival: WorkArrival, lastWords: string | null): Promise<MessageShown | null> {
    return this.ports.given(arrival, lastWords).catch(() => null);
  }

  /** Settles the messages the transcript shows as read, and answers them; the rest stay written. */
  private async settleRead(
    sessionId: string,
    lastWords: string | null,
  ): Promise<readonly { readonly arrival: WorkArrival; readonly answered: boolean }[]> {
    const read: { arrival: WorkArrival; answered: boolean }[] = [];
    for (const arrival of this.written.get(sessionId) ?? []) {
      const shown = await this.shown(arrival, lastWords);
      if (shown !== "absent") read.push({ arrival, answered: shown === "answered" });
    }
    if (read.length === 0) return read;
    const ids = read.map(({ arrival }) => arrival.itemId);
    const unread = (this.written.get(sessionId) ?? []).filter(
      ({ itemId }) => !ids.includes(itemId),
    );
    if (unread.length === 0) this.written.delete(sessionId);
    else this.written.set(sessionId, unread);
    await this.settled(ids);
    return read;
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

  /**
   * What a core before this one left, once the app said whose turn runs, or may run: without that a
   * working agent's message would be taken for one it never got.
   */
  async lookAtLeft(running: readonly string[]): Promise<void> {
    if (this.runs !== null || this.ports.arrivals === undefined) return;
    const runs = new Set(running);
    this.runs = runs;
    // Those a turn's end or an exit did not settle meanwhile, of sessions with no turn running.
    const due = [...this.written.values()].flatMap((arrivals) =>
      arrivals.flatMap((arrival) => {
        const context = this.heard.get(arrival.itemId);
        return context === undefined || runs.has(arrival.sessionId) ? [] : [{ arrival, context }];
      }),
    );
    this.heard.clear();
    for (const { arrival, context } of due) {
      this.unwrite(arrival);
      await this.judge(arrival, context).catch((error: unknown) =>
        this.notRecorded(arrival, error),
      );
    }
    for (const arrival of await this.ports.arrivals.left)
      if (!this.told.has(arrival.itemId))
        await this.settle(arrival, running.includes(arrival.sessionId));
  }

  private async settle(arrival: WorkArrival, runs: boolean): Promise<void> {
    try {
      await this.settleNow(arrival, runs);
    } catch (error) {
      await this.notRecorded(arrival, error);
    }
  }

  /** It stays on disk for the next start, whatever the app says of it meanwhile. */
  private async notRecorded(arrival: WorkArrival, error: unknown): Promise<void> {
    if (isInactive(error)) return this.dropped(arrival);
    this.unrecorded(arrival);
    this.ports.unrecorded(arrival, error);
  }

  /**
   * The app says it wrote a message a core before this one left to its agent's input: recorded, then
   * judged once the app says whose turn runs. An app that started again tells of it before that,
   * with no turn running, and from a session host that sends no end of the session it was written
   * to (pli_36dcd04d).
   */
  private async recordWritten(arrival: WorkArrival): Promise<void> {
    try {
      const context = await this.recordLeft(arrival);
      if (context === null) return;
      // Until then, a turn's end or an exit of its session settles it, as of one this process wrote.
      if (this.runs === null) this.heard.set(arrival.itemId, context);
      if (this.runs === null || this.runs.has(arrival.sessionId)) return this.recorded(arrival);
      await this.judge(arrival, context);
    } catch (error) {
      await this.notRecorded(arrival, error);
    }
  }

  /** It is no longer kept for its session's next turn end. */
  private unwrite({ sessionId, itemId }: WorkArrival): void {
    const rest = (this.written.get(sessionId) ?? []).filter((item) => item.itemId !== itemId);
    if (rest.length === 0) this.written.delete(sessionId);
    else this.written.set(sessionId, rest);
  }

  /**
   * Writes the record of a message a core before this one left, by its number and so once, also of
   * one it marked unsure: that one may never have been recorded. Null when there is nobody to
   * record it for, and it is struck.
   */
  private async recordLeft(arrival: WorkArrival): Promise<RoomContext | null> {
    const { sessionId, busy, itemId } = arrival;
    const later =
      arrival.later === "message" ? "message" : (this.marks.get(itemId) ?? arrival.later);
    const context = await this.ports.contextOf(sessionId);
    // Not an agent's conversation, or one that is gone: there is nobody to record it for.
    if (context === null) {
      await this.dropped(arrival);
      return null;
    }
    await this.ports.record(context, sessionId, busy, {
      itemId,
      left: true,
      ...(later === undefined ? {} : { later }),
    });
    return context;
  }

  private async settleNow(arrival: WorkArrival, runs: boolean): Promise<void> {
    const { sessionId, itemId } = arrival;
    const context = await this.recordLeft(arrival);
    if (context === null) return;
    if (arrival.unsure === true) {
      // Nobody knows whether its agent got it: as when a core before recorded it, nobody is given it.
      await this.ports.notGiven(context, itemId, "unknown");
      return this.answered.has(sessionId) ? undefined : this.ports.unsure(arrival);
    }
    if (runs) return this.recorded(arrival);
    await this.judge(arrival, context);
  }

  /** No turn of its session runs: what its transcript shows is with its agent, and nothing else is. */
  private async judge(arrival: WorkArrival, context: RoomContext): Promise<void> {
    const { itemId } = arrival;
    const shown = await this.ports.given(arrival, null).catch(() => null);
    if (shown !== null && shown !== "absent") return this.dropped(arrival);
    // Its turn ended, or its process did, and its transcript does not show it: its agent never read
    // it. A transcript Lervo cannot read says nothing of that.
    await this.ports.notGiven(context, itemId, shown === "absent" ? "unread" : "unknown");
    await this.ports.arrivals?.unsure(itemId);
    this.ports.unsure(arrival);
  }
}
