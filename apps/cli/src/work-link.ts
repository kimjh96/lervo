// The core link's side of work records (ADR-0700): what it hears of each session's turns goes to
// the work room, and the turns the room asks for go to the app. An app that asked for them gets them
// by themselves; until then they ride the answer to whatever a session writes.
import type { HostedDecodedEvent, HostedTurnEnd } from "@lervo/adapter-contract";

import type { TurnReport, TurnWatch, WatchedSessions } from "./core-link-turn-push.js";
import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import { followTurn, type SessionTurn } from "./room-turn.js";
import type { EndedWorkTurn, OwnerMessage } from "./work-room.js";
import type { WorkArrival, WorkArrivals } from "./work-arrivals.js";
import { isInactive, OwnerMessages } from "./work-messages.js";
import { callOf } from "./work-room-deliveries.js";

/** What the link asks of the work room. */
export interface WorkLinkRoom {
  ownerWrote(
    context: RoomContext,
    sessionId: string,
    busy: boolean,
    message?: OwnerMessage,
  ): Promise<void>;
  /** No agent is known to have got the message: its record is not called by itself. */
  messageNotGiven(context: RoomContext, messageId: string): Promise<void>;
  began(context: RoomContext, sessionId: string, deliveryId: string): Promise<void>;
  ended(
    context: RoomContext,
    sessionId: string,
    ended: EndedWorkTurn,
  ): Promise<readonly RoomDelivery[]>;
  backgroundEnded(context: RoomContext, sessionId: string): Promise<readonly RoomDelivery[]>;
  stopped(context: RoomContext, at: string): Promise<void>;
  cutOff(sessions: WatchedSessions): Promise<readonly RoomDelivery[]>;
  reported(report: TurnReport): Promise<boolean>;
  due(): Promise<readonly RoomDelivery[]>;
  /** The earliest reset time of a usage limit that holds an agent, or null. */
  nextReset(): Promise<string | null>;
  /** Of an agent's sessions in a conversation, the one whose turn was recorded last. */
  lastWorked(
    workspaceId: string,
    agentId: string,
    sessions: readonly string[],
  ): Promise<string | null>;
}

export interface WorkLinkPorts {
  now(): number;
  /** Runs once after a delay; answers how to call it off. */
  schedule(run: () => void, delayMs: number): () => void;
  /** Tells when a repository's records changed, never on a timer; answers how to stop. */
  watchRecords(changed: () => void): Promise<() => void>;
  /** Shows a line in the session's conversation, with the owner's words when they are its subject. */
  notice(sessionId: string, code: WorkNotice, text?: string): void;
  /** Keeps the owner's messages until they are with their agent; absent, in memory alone. */
  readonly arrivals?: Pick<WorkArrivals, "left" | "keep" | "settled" | "unsure">;
  newItemId(): string;
  /** Whether the session's transcript shows the message. */
  given?(arrival: WorkArrival): Promise<boolean>;
}

/**
 * What could not be saved, or cannot be recorded in this repository yet. `work_message_unsure`: nobody
 * knows whether the agent got the owner's message, which the line shows.
 */
export type WorkNotice =
  | "work_stop_unsaved"
  | "work_message_unrecorded"
  | "work_message_unsure"
  | "work_call_unrecorded"
  | "work_inactive";

interface Session {
  running: boolean;
  /** The owner stopped the turn that runs: its end, however late, says nothing more. */
  stopped: boolean;
  /** Something was written to the session since, so a turn runs after the stopped one. */
  wroteSince: boolean;
  /** Commands and subagents that still run, as the provider last said. */
  tasks: number;
  readonly turn: SessionTurn;
}

/** An agent in a conversation. */
const keyOf = ({ agentId, workspaceId }: { agentId: string; workspaceId: string }): string =>
  `${agentId}\0${workspaceId}`;

type Push = (turns: readonly RoomDelivery[]) => void;

export class WorkLink {
  private readonly sessions = new Map<string, Session>();
  /** Agents whose stop could not be saved: nothing starts for them from here. */
  private readonly unsaved = new Set<string>();
  /** What arrives is passed on in order; each step settles before the next starts. */
  private last: Promise<unknown> = Promise.resolve();
  private push: Push | null = null;
  private stopWatch: (() => void) | null = null;
  private stopTimer: (() => void) | null = null;
  private readonly messages: OwnerMessages;
  private lastAt = 0;

  constructor(
    private readonly room: WorkLinkRoom,
    private readonly contextOf: (sessionId: string) => Promise<RoomContext | null>,
    private readonly ports: WorkLinkPorts,
  ) {
    this.messages = new OwnerMessages({
      arrivals: ports.arrivals,
      newItemId: () => ports.newItemId(),
      contextOf,
      record: (...of) => room.ownerWrote(...of),
      notGiven: (...of) => room.messageNotGiven(...of),
      given: async (arrival) => ports.given?.(arrival) ?? false,
      unsure: ({ sessionId, text }) => ports.notice(sessionId, "work_message_unsure", text),
      unrecorded: ({ sessionId }) => ports.notice(sessionId, "work_message_unrecorded"),
    });
  }

  /** When something came: no two things of this process came at once. */
  private stamp(): string {
    this.lastAt = Math.max(this.ports.now(), this.lastAt + 1);
    return new Date(this.lastAt).toISOString();
  }

  private inOrder<T>(work: () => Promise<T>): Promise<T> {
    const done = this.last.then(work);
    this.last = done.catch(() => undefined);
    return done;
  }

  /** Settles when everything that arrived before was passed on. */
  settled(): Promise<void> {
    return this.inOrder(async () => undefined);
  }

  private of(sessionId: string): Session {
    const known = this.sessions.get(sessionId) ?? {
      running: false,
      stopped: false,
      wroteSince: false,
      tasks: 0,
      turn: { last: null, streaming: null },
    };
    this.sessions.set(sessionId, known);
    return known;
  }

  /** Passes something on; tried once more when it could not be saved, and then shown. */
  private with(
    sessionId: string,
    unsaved: WorkNotice,
    work: (context: RoomContext) => Promise<void>,
  ): Promise<boolean> {
    return this.inOrder(() => this.pass(sessionId, unsaved, work)).catch(() => false);
  }

  private async pass(
    sessionId: string,
    unsaved: WorkNotice,
    work: (context: RoomContext) => Promise<void>,
  ): Promise<boolean> {
    const context = await this.contextOf(sessionId);
    if (context === null) return true;
    for (let tries = 1; ; tries += 1)
      try {
        await work(context);
        return true;
      } catch (error) {
        const inactive = isInactive(error);
        if (!inactive && tries === 1) continue;
        this.ports.notice(sessionId, inactive ? "work_inactive" : unsaved);
        return false;
      }
  }

  /** The owner's message gets its record, and stays kept until a turn ended after it. */
  private async ownerWrote(arrival: WorkArrival): Promise<void> {
    const { sessionId, busy, itemId, saidAt } = arrival;
    let inactive = false;
    const passed = await this.pass(sessionId, "work_message_unrecorded", async (context) => {
      this.unsaved.delete(keyOf(context));
      try {
        await this.room.ownerWrote(context, sessionId, busy, { itemId, saidAt });
      } catch (error) {
        inactive = isInactive(error);
        throw error;
      }
    });
    if (passed) this.messages.recorded(arrival);
    // A repository whose records are not active has none to write, now or later.
    else if (inactive) await this.messages.dropped(arrival);
  }

  /** Whether a turn of the session runs, as this process saw it. */
  runs(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.running === true;
  }

  /**
   * A turn is written to the session: a call, or the owner's own words. Answers when the words are
   * kept on disk; null when nothing is.
   */
  sent(
    sessionId: string,
    deliveryId: string | undefined,
    owner: boolean,
    text = "",
  ): Promise<void> | null {
    const session = this.of(sessionId);
    if (!owner && (deliveryId === undefined || callOf(deliveryId) === null)) return null;
    void this.inOrder(() => this.messages.lookAtLeft([])).catch(() => undefined);
    // A stopped turn is over for the owner, though its end is still to come.
    const busy = session.running && !session.stopped;
    session.running = true;
    session.wroteSince = session.stopped;
    if (owner) {
      const kept = this.messages.keep({ sessionId, busy, saidAt: this.stamp(), text });
      void this.inOrder(async () => this.ownerWrote(await kept)).catch(() => undefined);
      return this.ports.arrivals === undefined ? null : kept.then(() => undefined);
    }
    void this.with(sessionId, "work_call_unrecorded", (context) =>
      this.room.began(context, sessionId, deliveryId!),
    );
    return null;
  }

  /**
   * What a session wrote: how its turns ended, and how many commands and subagents it runs when
   * that changed. Answers the turns that ride this answer.
   */
  async output(
    sessionId: string,
    events: readonly HostedDecodedEvent[],
    ends: readonly HostedTurnEnd[],
    tasks: number | null,
  ): Promise<readonly RoomDelivery[]> {
    const session = this.of(sessionId);
    const had = session.tasks;
    if (tasks !== null) session.tasks = tasks;
    for (const event of events) followTurn(session.turn, event);
    if (events.some((event) => event.kind === "status" && event.event === "turn_started"))
      session.running = true;
    const due: RoomDelivery[] = [];
    for (const end of ends) due.push(...(await this.ended(sessionId, session, end)));
    if (ends.length === 0 && had > 0 && session.tasks === 0)
      due.push(
        ...(await this.inOrder(async () => {
          const context = await this.contextOf(sessionId);
          return context === null ? [] : this.room.backgroundEnded(context, sessionId);
        })),
      );
    return this.given(due);
  }

  private ended(
    sessionId: string,
    session: Session,
    end: HostedTurnEnd | { readonly kind: "cut_off" },
  ): Promise<readonly RoomDelivery[]> {
    const text = session.turn.last;
    session.turn.last = null;
    if (end.kind !== "cut_off")
      void this.inOrder(() => this.messages.turnEnded(sessionId)).catch(() => undefined);
    if (session.stopped) {
      session.running = session.wroteSince;
      session.stopped = false;
      session.wroteSince = false;
      return Promise.resolve([]);
    }
    session.running = false;
    const background = session.tasks > 0;
    return this.inOrder(async () => {
      const context = await this.contextOf(sessionId);
      if (context === null) return [];
      return this.room.ended(context, sessionId, { end, text, background });
    });
  }

  /**
   * The owner pressed stop, whether a turn runs or not. The agent is held from now on; answers
   * whether that was saved. An unsaved stop holds in this process until the owner writes.
   */
  stop(sessionId: string): Promise<boolean> {
    const session = this.of(sessionId);
    session.stopped = session.running;
    session.wroteSince = false;
    const at = this.stamp();
    return this.with(sessionId, "work_stop_unsaved", async (context) => {
      this.unsaved.add(keyOf(context));
      await this.room.stopped(context, at);
      this.unsaved.delete(keyOf(context));
    });
  }

  /** {@link WorkLinkRoom.lastWorked} */
  lastWorked(...of: Parameters<WorkLinkRoom["lastWorked"]>): Promise<string | null> {
    return this.room.lastWorked(...of);
  }

  /** The session's process ended; a turn it was in was cut off. */
  exited(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    this.sessions.delete(sessionId);
    // Its process may have ended before it read them.
    void this.inOrder(() => this.messages.exited(sessionId)).catch(() => undefined);
    if (session?.running !== true) return;
    void this.ended(sessionId, { ...session, stopped: false, tasks: 0 }, { kind: "cut_off" })
      .then((due) => this.given(due))
      .catch(() => undefined);
  }

  /** The app asks for the turns the core starts by itself. */
  watch(push: Push, sessions: WatchedSessions): TurnWatch {
    this.push = push;
    void this.inOrder(async () => {
      await this.messages.lookAtLeft([...sessions.running, ...sessions.unknown]);
      for (const sessionId of sessions.running) this.of(sessionId).running = true;
      // The app may not have listed a turn whose answer from here is still on its way.
      const known = [...this.sessions].flatMap(([id, { running }]) => (running ? [id] : []));
      const running = [...new Set([...sessions.running, ...known])];
      this.give(await this.room.cutOff({ running, unknown: sessions.unknown }));
      this.stopWatch = await this.ports.watchRecords(() => void this.look());
      await this.arm();
    }).catch(() => undefined);
    return {
      reported: (report) => this.inOrder(() => this.room.reported(report)),
      stop: () => {
        this.push = null;
        this.stopWatch?.();
        this.stopTimer?.();
        this.stopWatch = null;
        this.stopTimer = null;
      },
    };
  }

  /** The records changed, or a limit was reset: what is due now goes to the app. */
  private look(): Promise<void> {
    return this.inOrder(async () => {
      if (this.push === null) return;
      this.give(await this.room.due());
      await this.arm();
    });
  }

  /** The one timer there is: the reset time a provider named. */
  private async arm(): Promise<void> {
    this.stopTimer?.();
    this.stopTimer = null;
    const reset = await this.room.nextReset();
    if (reset === null || this.push === null) return;
    const delay = Math.max(0, Date.parse(reset) - this.ports.now());
    this.stopTimer = this.ports.schedule(() => void this.look(), delay);
  }

  private give(turns: readonly RoomDelivery[]): void {
    const free = this.free(turns);
    if (free.length > 0) this.push?.(free);
  }

  /** The turns of agents whose stop is not waiting to be saved. */
  private free(turns: readonly RoomDelivery[]): readonly RoomDelivery[] {
    return turns.filter((turn) => !this.unsaved.has(keyOf(turn)));
  }

  /** What rides this answer: nothing when the app has them already. */
  private given(turns: readonly RoomDelivery[]): readonly RoomDelivery[] {
    if (this.push === null) return this.free(turns);
    this.give(turns);
    return [];
  }
}
