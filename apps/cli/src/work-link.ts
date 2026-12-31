// The core link's side of work records (ADR-0700): what it hears of each session's turns goes to
// the work room, and the turns the room asks for go to the app. An app that asked for them gets them
// by themselves; until then they ride the answer to whatever a session writes.
import type { HostedDecodedEvent, HostedTurnEnd } from "@lervo/adapter-contract";

import type { TurnReport, TurnWatch, WatchedSessions } from "./core-link-turn-push.js";
import { providerSessionDigest } from "./hosted-session-events.js";
import { isMessage, itemOfMessage, messageOfItem } from "./owner-message-ids.js";
import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import { answerEnded, followTurn, leaveTurn, takeTurnWords, turnChanges } from "./room-turn.js";
import type { WorkArrival } from "./work-arrivals.js";
import type { WorkLinkPorts, WorkLinkRoom, WorkNotice } from "./work-link-ports.js";
import { WorkPassing } from "./work-link-pass.js";
import { beginning, isInactive, keyOf, OwnerMessages } from "./work-messages.js";
import { failureShown } from "./work-save-failures.js";
import { callOf } from "./work-room-deliveries.js";
import type { PartedLook } from "./work-room-look.js";
import type { LookCause } from "./work-room-resting.js";
import { type SessionEnd, WorkSession } from "./work-session.js";
import { goesOnAfterPause, type SessionOpening, turnAfterPause } from "./work-turn-pauses.js";
import { UnjudgedEnds } from "./work-session-ends.js";

export type { NoticeShown, WorkLinkPorts, WorkLinkRoom, WorkNotice } from "./work-link-ports.js";

type End = Exclude<HostedTurnEnd, { kind: "hook_stopped" }> | { readonly kind: "cut_off" };
type Session = WorkSession<End>;

type Push = (turns: readonly RoomDelivery[]) => void;
/** Of each report of a step, in order: whether it was known, or why it failed. */
type Known = readonly PromiseSettledResult<boolean>[];

function settledOf<T>(pending: Promise<T>): Promise<PromiseSettledResult<T>> {
  return pending.then(
    (value) => ({ status: "fulfilled", value }),
    (reason: unknown) => ({ status: "rejected", reason }),
  );
}

/**
 * What a step passed on in order is for: an owner's message, a call written, a turn's end and the
 * judgment of one, what is due after an end, how the app said a call went, a stop, a process that
 * exited, the app asking for the turns, a look at the records, and a wait for all before it.
 */
export type WorkStep =
  | "message"
  | "call"
  | "turn_end"
  | "end"
  | "due"
  | "report"
  | "stop"
  | "exit"
  | "watch"
  | "look"
  | "settle";

/** Where what a session writes next stands: what its turn is of, and the steps queued before it. */
export interface TurnPlace {
  /** The numbers of the messages and calls the session's running turn is of. */
  readonly given: readonly string[];
  /** The steps passed on in order that have not settled. */
  readonly ahead: number;
  /** The same steps by what each is for; a kind with none is left out (pli_c9284e4b). */
  readonly aheadBy: Readonly<Partial<Record<WorkStep, number>>>;
}

export class WorkLink {
  private readonly sessions = new Map<string, Session>();
  private readonly unjudged = new UnjudgedEnds();
  /** Agents whose stop could not be saved: nothing starts for them from here. */
  private readonly unsaved = new Set<string>();
  /** What arrives is passed on in order; each step settles before the next starts. */
  private last: Promise<unknown> = Promise.resolve();
  /** How many places in the order were taken, so a look that has not begun sees what came behind. */
  private placed = 0;
  /** The steps passed on in order that have not settled, by what each is for. */
  private readonly queued = new Map<WorkStep, number>();
  /**
   * The one look that has not begun. It reads the records as they are when it begins, so every
   * change said before then is read by it, and a change adds no other look behind it: each look
   * reads every repository, and one queued per change held a turn's end, and the calls it starts,
   * behind looks for up to 150 minutes in 0.101.1 and 0.102.0 (pli_f3a66916). It moves once behind
   * the steps queued after it ({@link inOrder}).
   */
  private waitingLook: Promise<void> | null = null;
  /** What the look that begins next is for: `sessions` once anything but the records asked for it. */
  private nextCause: LookCause = "sessions";
  /**
   * The look whose parts run now. One runs at a time, and the next is queued once it is over, so no
   * two parts wait in the order together and an end waits for one at most (ADR-0873).
   */
  private activeLook: Promise<void> | null = null;
  /**
   * The reports queued last whose step has not begun; a report said before then joins them, so the
   * records are read once for all (pli_c9284e4b). A new core hears every report the app kept, and
   * one step each held a turn's end behind 253 of them for 25s.
   */
  private waitingReports: {
    readonly reports: TurnReport[];
    readonly known: Promise<Known>;
  } | null = null;
  private push: Push | null = null;
  /**
   * False once the app asked another process for the turns (`turns.unwatch`, pli_3c8d04bb): the
   * session host drops what this one would give, so it gives nothing and looks no more.
   */
  private handing = true;
  private stopWatch: (() => void) | null = null;
  private stopTimer: (() => void) | null = null;
  private readonly messages: OwnerMessages;
  /** This app numbers the owner's messages, so a text without a number is not the owner's. */
  private numbered = false;
  private readonly passing: WorkPassing;

  constructor(
    private readonly room: WorkLinkRoom,
    private readonly contextOf: (sessionId: string) => Promise<RoomContext | null>,
    private readonly ports: WorkLinkPorts,
  ) {
    this.passing = new WorkPassing(contextOf, ports);
    this.messages = new OwnerMessages({
      arrivals: ports.arrivals,
      newItemId: () => ports.newItemId(),
      contextOf,
      record: (...of) => room.ownerWrote(...of),
      notGiven: (...of) => room.messageNotGiven(...of),
      given: async (arrival, lastWords) => ports.given?.(arrival, lastWords) ?? null,
      unsure: ({ sessionId, itemId, text }) =>
        ports.notice(sessionId, "work_message_unsure", {
          text: beginning(text),
          message: messageOfItem(itemId),
        }),
      unrecorded: ({ sessionId }, error) => {
        ports.failed?.("work_message_unrecorded", 1, error);
        ports.notice(sessionId, "work_message_unrecorded", failureShown(error));
      },
    });
  }

  /**
   * Passes a step on in order. A part of a look that has not begun when its place comes, and has a
   * step queued after it, moves once behind the last step queued: it reads the records when it
   * begins, so it reads what those steps changed too. On 0.103.0 a look queued
   * after every step said while another look waited, so 18 of 25 turn ends late in 4.2 hours waited
   * behind looks queued before them, 19 of their 33 steps ahead, at a p95 of 2,540 ms each
   * (pli_d9f2fa68). It moves once only: moving again while steps kept coming, it began only when
   * none came, and in Orin's probe of reports every 1 ms it began 3,004 and 5,903 ms after its
   * change, and a report queued with it waited as long. A step queued after it has moved waits for
   * it, so an end waits behind one part of one look at most (ADR-0873).
   */
  private inOrder<T>(step: WorkStep, work: () => Promise<T>): Promise<T> {
    // A report said after this step is passed on after it, never with reports queued before it.
    this.waitingReports = null;
    this.queued.set(step, (this.queued.get(step) ?? 0) + 1);
    const done = new Promise<T>((resolve, reject) => {
      let moved = false;
      const place = (): void => {
        this.placed += 1;
        const at = this.placed;
        this.last = this.last.then(() => {
          if (step === "look" && !moved && this.placed !== at) {
            moved = true;
            return place();
          }
          return Promise.resolve().then(work).then(resolve, reject);
        });
      };
      place();
    }).finally(() => {
      const left = this.queued.get(step)! - 1;
      if (left === 0) this.queued.delete(step);
      else this.queued.set(step, left);
    });
    return done;
  }

  /** Where what the session writes next stands, read before it is passed on. */
  placeOf(sessionId: string): TurnPlace {
    const aheadBy = Object.fromEntries(this.queued);
    const ahead = [...this.queued.values()].reduce((sum, count) => sum + count, 0);
    return { given: this.sessions.get(sessionId)?.ids ?? [], ahead, aheadBy };
  }

  /** Settles when everything that arrived before was passed on, and the looks it asked for are over. */
  async settled(): Promise<void> {
    await this.inOrder("settle", async () => undefined);
    await Promise.all([this.activeLook, this.waitingLook]);
  }

  private of(sessionId: string): Session {
    const known = this.sessions.get(sessionId) ?? new WorkSession<End>();
    this.sessions.set(sessionId, known);
    return known;
  }

  /** Passes something on; tried once more when it could not be saved, and then shown. */
  private with(
    sessionId: string,
    unsaved: WorkNotice,
    work: (context: RoomContext) => Promise<void>,
  ): Promise<boolean> {
    return this.inOrder("call", () => this.passing.pass(sessionId, unsaved, work)).catch(
      () => false,
    );
  }

  /** The owner's message gets its record, and stays kept until a turn ended after it. */
  private async ownerWrote(
    arrival: WorkArrival,
    before: ReadonlyMap<string, string>,
  ): Promise<void> {
    const { sessionId, busy, itemId } = arrival;
    let inactive = false;
    this.unsaved.delete(sessionId);
    const passed = await this.passing.pass(
      sessionId,
      "work_message_unrecorded",
      async (context) => {
        this.unsaved.delete(keyOf(context));
        await this.messages.later(before, keyOf(context), "message");
        try {
          await this.room.ownerWrote(context, sessionId, busy, { itemId });
        } catch (error) {
          inactive = isInactive(error);
          throw error;
        }
      },
    );
    if (passed) this.messages.recorded(arrival);
    // A repository whose records are not active has none to write, now or later.
    else if (inactive) await this.messages.dropped(arrival);
    else this.messages.unrecorded(arrival);
  }

  /**
   * Whether a turn of the session runs, as this process saw it. With `at`, only a turn that may have
   * run then: one that began by that time, or whose beginning this process did not see.
   */
  runs(sessionId: string, at?: string): boolean {
    const session = this.sessions.get(sessionId);
    if (session?.running !== true) return false;
    const { since } = session;
    return at === undefined || since === null || since <= Date.parse(at);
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
    messageId?: string,
    pressedAtMs?: number,
  ): Promise<void> | null {
    const session = this.of(sessionId);
    this.numbered ||= messageId !== undefined;
    // An app that numbers the owner's messages numbers all of them, and nothing else.
    const owners = messageId !== undefined || (owner && !this.numbered);
    if (deliveryId !== undefined && session.goesOn(deliveryId, this.ports.now())) {
      this.ports.pauses?.wentOn(sessionId);
      this.pausesFollow(sessionId);
      return null;
    }
    if (!owners && (deliveryId === undefined || callOf(deliveryId) === null)) return null;
    // A stopped turn is over for the owner, though its end is still to come.
    const { busy } = session;
    session.gave(messageId ?? deliveryId ?? null, this.ports.now());
    this.pausesFollow(sessionId);
    if (owners) {
      const before = this.messages.before();
      const kept = this.messages.keep(
        {
          sessionId,
          busy,
          saidAt: new Date(this.ports.now()).toISOString(),
          text,
          ...(pressedAtMs === undefined ? {} : { pressedAt: new Date(pressedAtMs).toISOString() }),
        },
        messageId === undefined ? undefined : itemOfMessage(messageId),
      );
      void this.inOrder("message", async () => this.ownerWrote(await kept, before)).catch(
        () => undefined,
      );
      return this.ports.arrivals === undefined ? null : kept.then(() => undefined);
    }
    void this.with(sessionId, "work_call_unrecorded", (context) =>
      this.room.began(context, sessionId, deliveryId!),
    );
    return null;
  }

  /**
   * What a session wrote: how its turns ended, how many commands and subagents it runs when that
   * changed, which of its messages ended an answer or were worded by the provider, and where its provider took up work, as
   * {@link WorkSession.takesLateEnd} reads it. Answers the turns that ride this answer.
   */
  async output(
    sessionId: string,
    events: readonly HostedDecodedEvent[],
    ends: readonly HostedTurnEnd[],
    tasks: number | null,
    answers: readonly string[] = [],
    uptakes: readonly number[] | null = [],
    retold: readonly string[] = [],
  ): Promise<readonly RoomDelivery[]> {
    const session = this.of(sessionId);
    if (session.takesLateEnd(ends.length, uptakes)) {
      const rest = leaveTurn(session.turn, events, answers, retold);
      const after = this.output(
        sessionId,
        rest.events,
        ends.slice(1),
        tasks,
        rest.answers,
        [],
        retold,
      );
      // Nothing is judged again, but what waited while the provider wrote on may start now.
      const free = this.inOrder("due", () => this.dueAfter()).catch(() => []);
      return [...(await after), ...(await free)];
    }
    const had = session.tasks;
    if (tasks !== null) session.tasks = tasks;
    this.ports.pauses?.heard(sessionId, { events, background: tasks !== null });
    for (const event of events) followTurn(session.turn, event, retold);
    for (const text of answers) answerEnded(session.turn, text);
    const changes = turnChanges(events);
    if (changes.includes("turn_started")) session.began(this.ports.now());
    // Every end is taken before any is saved: once the answer goes at its bound, the next output
    // may arrive while a save waits, and must not lend its words or its turn to an end (Bora, #1167).
    const ending = ends.map((end) => this.turnEnded(sessionId, session, end));
    // A turn that began behind the last of them runs on, so nothing is given to the session yet.
    if (ends.length > 0 && changes.at(-1) === "turn_started") session.began(this.ports.now());
    this.pausesFollow(sessionId);
    const due: RoomDelivery[] = [];
    for (const turns of ending) due.push(...(await turns));
    if (ends.length === 0 && had > 0 && session.tasks === 0)
      due.push(
        ...(await this.turned(sessionId, (context) =>
          this.room.backgroundEnded(context, sessionId),
        )),
      );
    return due;
  }

  /**
   * The provider ended a turn. One that Lervo paused is not over, nor is it by the end of a turn that
   * came between, such as of the owner's words: the turn that goes on ends it (ADR-1076).
   */
  private turnEnded(
    sessionId: string,
    session: Session,
    end: HostedTurnEnd,
  ): Promise<readonly RoomDelivery[]> {
    const goesOn = this.ports.pauses?.ended(sessionId) ?? null;
    if (session.paused !== null) {
      this.messagesRead(sessionId);
      return Promise.resolve([]);
    }
    if (end.kind === "hook_stopped") {
      if (goesOn !== null && this.handing) return this.goOn(sessionId, session, goesOn);
      // A hook of the owner's stopped it, or another process gives this session its turns.
      return this.ended(sessionId, session, { kind: goesOn === null ? "normal" : "cut_off" });
    }
    return this.ended(sessionId, session, end);
  }

  /** The turn that goes on after a pause; without one, the paused turn was cut off. */
  private async goOn(
    sessionId: string,
    session: Session,
    id: string,
  ): Promise<readonly RoomDelivery[]> {
    session.pause(id);
    this.messagesRead(sessionId);
    const context = await this.contextOf(sessionId).catch(() => null);
    if (context !== null) return this.given([turnAfterPause(id, sessionId, context)]);
    return this.pauseCutOff(sessionId, session, id);
  }

  private pauseCutOff(
    sessionId: string,
    session: Session,
    id: string,
  ): Promise<readonly RoomDelivery[]> {
    session.goesOnNoMore(id);
    return this.ended(sessionId, session, { kind: "cut_off" });
  }

  /** Offers a turn on outdated settings its pause, or withdraws it, as the session stands now. */
  private pausesFollow(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (session !== undefined) this.ports.pauses?.follow(sessionId, session);
  }

  /**
   * The session host opened the session's decoder. Only a session with an agent is paused, since a
   * turn that goes on is given to one.
   */
  async opened(sessionId: string, provider: string, opening: SessionOpening): Promise<void> {
    const { pauses } = this.ports;
    if (pauses === undefined) return;
    pauses.opened(sessionId, providerSessionDigest(provider, sessionId), opening);
    if (!opening.outdated) return;
    if ((await this.contextOf(sessionId).catch(() => null)) === null) return;
    pauses.outdated(sessionId);
    this.pausesFollow(sessionId);
  }

  private messagesRead(sessionId: string): void {
    void this.inOrder("turn_end", () => this.messages.turnPaused(sessionId)).catch(() => undefined);
  }

  private ended(sessionId: string, session: Session, end: End): Promise<readonly RoomDelivery[]> {
    // What the person saw last says whether their message was answered, whoever worded it.
    const { latest } = session.turn;
    const ended = {
      end,
      ...takeTurnWords(session.turn),
      background: session.tasks > 0,
      startedMs: session.since,
    };
    const answered = this.inOrder("turn_end", () =>
      this.messages.turnEnded(sessionId, latest),
    ).catch((): readonly string[] => []);
    // The stopped turn says nothing more, but what waited for its last words may start now.
    return session.ended(ended)
      ? this.judged(sessionId, ended, answered)
      : this.inOrder("due", () => this.dueAfter()).catch(() => []);
  }

  /**
   * Judges an end of the session in its place in the order. Until that step begins, nothing is given
   * to the session: on 0.101.1 a look queued before Bora's 02:37Z end gave her the next call, and
   * the end, judged at 03:24:53Z, took the calls that new turn was told for its own (pli_3c0801e7).
   * The step that judges it asks for the look that gives out what is due after it.
   */
  private judged(
    sessionId: string,
    ended: SessionEnd<End>,
    answered: Promise<readonly string[]> = Promise.resolve([]),
  ): Promise<readonly RoomDelivery[]> {
    const before = this.messages.before();
    const begun = this.unjudged.taken(sessionId);
    return this.turned(
      sessionId,
      async (context) => {
        // An older app tells of a stop only by how the turn ended.
        if (ended.end.kind === "stopped") await this.messages.later(before, keyOf(context), "stop");
        // Known by now: its step came before this one.
        return this.room.ended(context, sessionId, { ...ended, answered: await answered });
      },
      begun,
    );
  }

  /**
   * What a turn's end sets off; an end that could not be saved is tried once more, and shown. Its
   * step only judges it: the look with its calls has its own place in the order, so the answer, and
   * every end behind it, wait for no look (ADR-0873).
   */
  private turned(
    sessionId: string,
    work: (context: RoomContext) => Promise<void>,
    begun: () => void = () => undefined,
  ): Promise<readonly RoomDelivery[]> {
    return this.inOrder("end", async () => {
      // Also when the conversation cannot be read: an end that is never judged holds nothing back.
      begun();
      await this.passing.pass(sessionId, "work_turn_unrecorded", work);
      return this.dueAfter();
    }).catch(() => []);
  }

  /**
   * What is due after a step, for its answer: nothing while an app asks for the turns, which gets
   * them from the look asked for here. Before that they can only ride the answer, so the step looks
   * itself. Either way a call is decided and goes out in one step, so a stop's step comes wholly
   * before it, and holds it, or wholly after it went out (Bora, #1740).
   */
  private async dueAfter(): Promise<readonly RoomDelivery[]> {
    if (this.push === null) return this.given(await this.room.due());
    void this.look().catch(() => undefined);
    return [];
  }

  /** How the app says a call, or a message of the owner's, went. */
  async reported(report: TurnReport): Promise<boolean> {
    const { deliveryId, outcome } = report;
    const held = [...this.sessions].find(([, session]) => session.holds(deliveryId))?.[0];
    const sessionId = report.sessionId ?? held ?? null;
    const session = sessionId === null ? undefined : this.sessions.get(sessionId);
    if (goesOnAfterPause(deliveryId)) {
      // No record holds it. Not written, it leaves its work without a turn, which is given again.
      if (outcome !== "written" && session?.holds(deliveryId) === true)
        await this.pauseCutOff(sessionId!, session, deliveryId);
      return true;
    }
    const late = outcome === "written" ? null : (session?.notGiven(deliveryId) ?? null);
    const known = await this.inReports({ ...report, sessionId });
    if (late !== null) await this.judged(sessionId!, late);
    // The agent may be free for what waited.
    else if (outcome !== "written") await this.look();
    return known;
  }

  /** Passes the report on in order, with the reports said before its step begins. */
  private async inReports(report: TurnReport): Promise<boolean> {
    let waiting = this.waitingReports;
    if (waiting === null) {
      const reports: TurnReport[] = [];
      const known = this.inOrder("report", () => {
        if (this.waitingReports?.reports === reports) this.waitingReports = null;
        return this.passReports(reports);
      });
      waiting = { reports, known };
      this.waitingReports = waiting;
    }
    const at = waiting.reports.push(report) - 1;
    const result = (await waiting.known)[at]!;
    if (result.status === "rejected") throw result.reason;
    return result.value;
  }

  /** Calls next to each other go to the room together; each message of the owner's alone. */
  private async passReports(reports: readonly TurnReport[]): Promise<Known> {
    const known: PromiseSettledResult<boolean>[] = [];
    for (let at = 0; at < reports.length;) {
      if (isMessage(reports[at]!.deliveryId)) {
        known.push(await settledOf(this.passMessageReport(reports[at]!)));
        at += 1;
        continue;
      }
      let end = at + 1;
      while (end < reports.length && !isMessage(reports[end]!.deliveryId)) end += 1;
      const calls = reports.slice(at, end);
      const passed = await settledOf(this.room.reported(calls));
      // A step the room could not take at all fails each of its calls, and no message beside them.
      known.push(...(passed.status === "fulfilled" ? passed.value : calls.map(() => passed)));
      at = end;
    }
    return known;
  }

  private async passMessageReport(report: TurnReport): Promise<boolean> {
    const { deliveryId, sessionId, outcome } = report;
    const context = sessionId === null ? null : await this.contextOf(sessionId);
    if (sessionId === null || context === null) return false;
    const itemId = itemOfMessage(deliveryId);
    if (outcome === "returned") await this.room.messageReturned(context, sessionId, itemId);
    if (outcome === "unknown") await this.room.messageNotGiven(context, itemId, "unknown");
    await this.messages.reported(sessionId, itemId, outcome);
    return true;
  }

  /**
   * The owner pressed stop, whether a turn runs or not. The agent is held from now on; answers
   * whether that was saved. An unsaved stop holds in this process until the owner writes.
   */
  stop(sessionId: string): Promise<boolean> {
    const session = this.of(sessionId);
    session.stop();
    this.pausesFollow(sessionId);
    const before = this.messages.before();
    return this.inOrder("stop", () => {
      // Held by its session too, for a conversation that cannot be read.
      this.unsaved.add(sessionId);
      return this.passing.pass(sessionId, "work_stop_unsaved", async (context) => {
        this.unsaved.add(keyOf(context));
        // A stop is saved although its order could not be kept beside the messages: it says so then.
        const ordered = await this.messages.later(before, keyOf(context), "stop");
        await this.room.stopped(context, ordered);
        this.unsaved.delete(keyOf(context));
        this.unsaved.delete(sessionId);
      });
    });
  }

  /** The words of a message that is kept, by its number; null when there is none. */
  async message(messageId: string): Promise<string | null> {
    return isMessage(messageId)
      ? ((await this.ports.arrivals?.textOf(itemOfMessage(messageId))) ?? null)
      : null;
  }

  /** What the room reads of its records and of the turns it made, changing nothing. */
  get records(): Pick<WorkLinkRoom, "lastWorked" | "senderOf" | "sentBy"> {
    return this.room;
  }

  /** The session's process ended; a turn it was in was cut off. */
  exited(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    this.ports.pauses?.exited(sessionId);
    // Its process may have ended before it read them.
    void this.inOrder("exit", () => this.messages.exited(sessionId)).catch(() => undefined);
    if (session?.startsAgain() === true) return;
    this.sessions.delete(sessionId);
    if (session?.running !== true) return;
    void this.judged(sessionId, {
      end: { kind: "cut_off" },
      ...takeTurnWords(session.turn),
      background: false,
      startedMs: session.since,
    }).catch(() => undefined);
  }

  /**
   * A turn of the session ended on a core this one replaced (`turns.ended`, pli_18bc49f9). This
   * process counted it as running only because `turns.watch` named it, and the core that followed
   * the turn judged its end, so this one judges nothing: the session is free, and what waited for
   * it may go. Without this, calls to its agent waited until its process ended, and that exit was
   * judged a second time, as cut off.
   */
  async endedElsewhere(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session?.endedElsewhere() !== true) return;
    takeTurnWords(session.turn);
    await this.look();
  }

  /**
   * The app says that no turn of the session runs, and that no core read the end: the output that
   * may have held it was lost (`turns.ended` with `unread`, pli_aac69cff). Its process lives, so the
   * session stays, and what still counts as running here is judged once, as cut off. A session that
   * no longer counts as running had its end judged already, and only the answer was lost. When the
   * end comes after all, it is not judged again ({@link WorkSession.takesLateEnd}).
   */
  async endedUnread(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session?.running !== true) return;
    session.judgedUnread();
    const ending: Promise<unknown>[] = [];
    // The end of a turn the owner stopped leaves what was given after the stop, whose end is lost too.
    while (session.running) ending.push(this.ended(sessionId, session, { kind: "cut_off" }));
    await Promise.all(ending);
  }

  /** The app asks for the turns the core starts by itself. */
  watch(push: Push, sessions: WatchedSessions): TurnWatch {
    // The app asks this process for the turns again, also after it asked another (Orin, #1842).
    this.handing = true;
    this.push = push;
    this.numbered ||= sessions.messageIds === true;
    // The sessions the app says run are known to run before anything can fail, so their ends and
    // exits are judged and nothing is given to them meanwhile (pli_16b57b59).
    for (const sessionId of sessions.running) this.of(sessionId).began(null);
    void this.inOrder("watch", async () => {
      // Messages that cannot be read now, as while a core that replaced another upgrades the
      // records, keep neither the turns cut off before from being owed nor the records from being
      // watched: the app took this ask for done and asks no more (pli_16b57b59).
      try {
        await this.messages.lookAtLeft([...sessions.running, ...sessions.unknown]);
      } catch {
        // Reported where the records failed to read.
      }
      // The app may not have listed a turn whose answer from here is still on its way.
      const known = [...this.sessions].flatMap(([id, { running }]) => (running ? [id] : []));
      const running = [...new Set([...sessions.running, ...known])];
      await this.room.cutOff({ running, unknown: sessions.unknown });
      if (this.push !== push) return;
      this.stopWatch = await this.ports.watchRecords(
        () => void this.look("records").catch(() => undefined),
      );
      // It settles the turns cut off before, then gives out what is due, in parts of its own.
      void this.look().catch(() => undefined);
    }).catch(() => undefined);
    return { reported: (report) => this.reported(report), stop: () => this.stopWatching() };
  }

  private stopWatching(): void {
    this.push = null;
    this.stopWatch?.();
    this.stopTimer?.();
    this.stopWatch = null;
    this.stopTimer = null;
  }

  /**
   * The app asked another process for the turns (`turns.unwatch`). From now on this one gives no
   * call, by itself or on an answer, and no longer looks at the records; it still judges the ends of
   * the turns it hears, which the app tells the process it asked (`turns.ended`).
   */
  unwatch(): void {
    this.handing = false;
    this.stopWatching();
  }

  /** Whether this process gives calls out: false once the app asked another ({@link unwatch}). */
  handsOut(): boolean {
    return this.handing;
  }

  /** What is due now goes to the app. A look that has not begun is the look for every cause. */
  private look(cause: LookCause = "sessions"): Promise<void> {
    if (cause === "sessions") this.nextCause = cause;
    if (this.waitingLook !== null) return this.waitingLook;
    const begun = (): void => {
      this.waitingLook = null;
      this.activeLook = look;
    };
    const parts = () => this.lookInParts(begun);
    const { activeLook } = this;
    const look = (activeLook === null ? parts() : activeLook.then(parts, parts)).finally(() => {
      if (this.activeLook === look) this.activeLook = null;
    });
    this.waitingLook = look;
    return look;
  }

  /**
   * Runs a look part by part, each a step of its own at the end of the order, and gives out the
   * calls of each in the step that found them.
   */
  private async lookInParts(begun: () => void): Promise<void> {
    const look = await this.inOrder("look", async () => {
      begun();
      const begins = this.room.look(this.nextCause);
      this.nextCause = "records";
      return (await this.lookPart(begins)) ? begins : null;
    });
    let left = look !== null;
    while (left) left = await this.inOrder("look", () => this.lookPart(look!));
  }

  /** Runs one part of a look; answers whether parts are left. */
  private async lookPart(look: PartedLook): Promise<boolean> {
    if (this.push === null) return false;
    const { calls, over } = await look.next();
    this.give(calls);
    if (over !== null) this.arm(over.nextAt);
    return over === null;
  }

  /** The one timer there is: the next time records move by themselves, as the last look read it. */
  private arm(reset: string | null): void {
    this.stopTimer?.();
    this.stopTimer = null;
    if (reset === null || this.push === null) return;
    const delay = Math.max(0, Date.parse(reset) - this.ports.now());
    this.stopTimer = this.ports.schedule(
      () => void this.look("records").catch(() => undefined),
      delay,
    );
  }

  private give(turns: readonly RoomDelivery[]): void {
    if (turns.length > 0) this.push?.(turns);
  }

  /** Whether an end of the session came and its judgment has not begun ({@link judged}). */
  judging(sessionId: string): boolean {
    return this.unjudged.judging(sessionId);
  }

  /**
   * Whether the owner's stop of the agent, or of the session, waits to be saved. The room asks it
   * before a call goes out, so a call held for it is said as held, never as given (Bora, #1740).
   */
  stopUnsaved(agent: { workspaceId: string; agentId: string }, sessionId: string | null): boolean {
    return this.unsaved.has(keyOf(agent)) || (sessionId !== null && this.unsaved.has(sessionId));
  }

  /** What rides this answer: nothing when the app has them already. */
  private given(turns: readonly RoomDelivery[]): readonly RoomDelivery[] {
    if (this.push === null) return turns;
    this.give(turns);
    return [];
  }
}
