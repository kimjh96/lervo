// Between a conversation's turns and the work records (ADR-0700): an owner's message becomes a
// record, a turn's end is judged for the record it was for, and the records that call agents become
// turns. Text calls nobody. What must outlive the process is in the ledger; this keeps in memory
// only what a turn is for, what it was shown, and the words of the turns that made changes.
import {
  ownerMessageUnread,
  ownerMessageUnsure,
  ownerStopped,
  ownerTookBack,
  ownerWrote,
  shownResults,
  type WorkAgent,
  type WorkLedger,
  workOf,
  type WorkTurnEnding,
} from "@lervo/repository-knowledge";

import type { TurnReport, WatchedSessions } from "./core-link-turn-push.js";
import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import { addressedBy, callWords, type TurnMessages } from "./room-turn.js";
import { ownerLine } from "./work-call-text.js";
import { callMissed, CutOffTurns } from "./work-room-cut-off.js";
import { saveTurnEnd, type TurnEndPart } from "./work-room-turn-end.js";
import { judgeHeldEndsBehindCalls } from "./work-room-held-calls.js";
import { HeldEnds } from "./work-room-held-ends.js";
import { endWatchedWaits } from "./work-room-waits.js";
import { TurnWords } from "./work-room-words.js";
import { persistWorkWords } from "./work-words-store.js";
import { lastWorked, nextRecordTime, readable, recordedSenders } from "./work-room-records.js";
import { callOf, WorkDeliveries, type DeliverySender } from "./work-room-deliveries.js";
import { LookTimer } from "./work-look-cost.js";
import type { WorkRoomPorts } from "./work-room-port-contract.js";

export { deliveryIdOf } from "./work-room-deliveries.js";
export type { WorkRoomPorts } from "./work-room-port-contract.js";
export type { DeliverySender } from "./work-room-deliveries.js";

/**
 * A turn's end, with every message of the turn that may name an agent (pli_6e2c6336) or ended an
 * answer (pli_f04ac257), its last words too.
 */
export interface EndedWorkTurn extends TurnMessages {
  readonly end: WorkTurnEnding;
  /** A command or a subagent the turn started still runs, so the turn has not ended yet. */
  readonly background: boolean;
}

/** One of the owner's messages: the ID it is recorded under once. */
export interface OwnerMessage {
  readonly itemId: string;
  /** What the owner did there after it, when it is recorded late. */
  readonly later?: "message" | "stop";
  /** It is recorded late, and what came after it may not be known. */
  readonly left?: true;
}

interface Turn {
  readonly itemId: string;
  readonly shown: readonly { readonly itemId: string; readonly revision: number }[];
  readonly startedMs: number;
}

/** Whether the agent read the owner's message: unknown, or never, as its transcript showed. */
export type MessageRead = "unknown" | "unread";

const partyOf = (context: RoomContext): WorkAgent => ({
  kind: "agent",
  agentId: context.agentId,
  workspaceId: context.workspaceId,
});

export class WorkRoom {
  private readonly turns = new Map<string, Turn>();
  private readonly held = new HeldEnds();
  private readonly words = new TurnWords(persistWorkWords());

  /** Settles when everything that arrived before is done: what arrives is handled in order. */
  private last: Promise<unknown> = Promise.resolve();

  private readonly deliveries: WorkDeliveries;
  private readonly cutOffs: CutOffTurns;

  constructor(private readonly ports: WorkRoomPorts) {
    this.cutOffs = new CutOffTurns(ports);
    this.deliveries = new WorkDeliveries(ports, this.words, (sessionId) =>
      this.held.holdsCalls(sessionId),
    );
  }

  /** Runs `work` before anything that arrives from now on, which then waits for it in order. */
  first(work: () => Promise<unknown>): Promise<unknown> {
    return this.inOrder(work);
  }

  private inOrder<T>(work: () => Promise<T>): Promise<T> {
    const done = this.last.then(work);
    this.last = done.catch(() => undefined);
    return done;
  }

  /**
   * The owner wrote to the agent of a session: the record of it, and the turn it starts. `busy`: a
   * turn of the session was running.
   */
  ownerWrote(
    context: RoomContext,
    sessionId: string,
    busy: boolean,
    message: OwnerMessage = { itemId: this.ports.newItemId() },
  ): Promise<void> {
    return this.inOrder(() => this.ownerWroteNow(context, sessionId, busy, message));
  }

  private async ownerWroteNow(
    context: RoomContext,
    sessionId: string,
    busy: boolean,
    { itemId, later, left }: OwnerMessage,
  ): Promise<void> {
    const root = context.repositoryRoot;
    if (root === undefined) return;
    const agent = partyOf(context);
    const running = busy ? await this.turnOf(root, context, sessionId) : null;
    const move = await this.ports.move(
      root,
      (ledger) => {
        const other = running === null ? undefined : ledger.records.get(running.itemId);
        return ownerWrote(ledger, {
          agent,
          itemId,
          title: "The owner's message",
          startsTurn: other === undefined || other.requester.kind === "owner",
          now: this.ports.now(),
          retired: !context.team.some((member) => member.agentId === context.agentId),
          ...(later === undefined ? {} : { later }),
          ...(left === undefined ? {} : { left }),
        });
      },
      await this.ports.sessionDigest(sessionId),
    );
    if (!move.ok) return;
    const started = move.events.some(({ type }) => type === "plan.work.called");
    if (started) this.ownerTurn(sessionId, move.itemId);
  }

  /** No agent is known to have got the owner's message: its record is not called by itself. */
  messageNotGiven(context: RoomContext, messageId: string, read: MessageRead): Promise<void> {
    const mark = (ledger: WorkLedger) =>
      read === "unread"
        ? ownerMessageUnread(ledger, messageId, partyOf(context))
        : ownerMessageUnsure(ledger, messageId);
    return this.inOrder(async () => {
      const root = context.repositoryRoot;
      if (root === undefined) return;
      // Nothing to mark writes nothing, also while the records cannot be written.
      const marks = mark(await this.ports.ledger(root));
      if (marks.ok && marks.events.length > 0) await this.ports.move(root, mark);
    });
  }

  /** The session's agent never got the owner's message, and the app gave its words back. */
  messageReturned(context: RoomContext, sessionId: string, messageId: string): Promise<void> {
    return this.inOrder(async () => {
      if (!this.ports.runs(sessionId)) this.turns.delete(sessionId);
      const root = context.repositoryRoot;
      if (root !== undefined)
        await this.ports.move(root, (ledger) => ownerTookBack(ledger, messageId));
    });
  }

  /** A call's turn was written to the session. */
  began(context: RoomContext, sessionId: string, deliveryId: string): Promise<void> {
    return this.inOrder(() => this.beganNow(context, sessionId, deliveryId));
  }

  private async beganNow(
    context: RoomContext,
    sessionId: string,
    deliveryId: string,
  ): Promise<void> {
    const call = callOf(deliveryId);
    const root = context.repositoryRoot;
    if (call === null || root === undefined) return;
    await this.deliveries.recorded(root, call, await this.ports.sessionDigest(sessionId));
    await this.start(root, sessionId, call.itemId);
  }

  /** The owner's words show no result, so accept none; words joining a running turn keep its own. */
  private ownerTurn(sessionId: string, itemId: string): void {
    const running = this.turns.get(sessionId);
    if (running?.itemId === itemId) return;
    this.turns.set(sessionId, { itemId, shown: [], startedMs: Date.parse(this.ports.now()) });
  }

  private async start(root: string, sessionId: string, itemId: string): Promise<void> {
    const ledger = await this.ports.ledger(root);
    const record = ledger.records.get(itemId);
    const shown = record === undefined ? [] : shownResults(ledger, record);
    this.turns.set(sessionId, {
      itemId,
      shown: shown.map(({ itemId: shownId, revision }) => ({ itemId: shownId, revision })),
      startedMs: Date.parse(this.ports.now()),
    });
  }

  /** What a session's turn is for: as this process saw it start, or as the ledger says. */
  private async turnOf(
    root: string,
    context: RoomContext,
    sessionId: string,
  ): Promise<Turn | null> {
    const known = this.turns.get(sessionId);
    if (known !== undefined) return known;
    const digest = await this.ports.sessionDigest(sessionId);
    const call = digest === null ? undefined : (await this.ports.ledger(root)).sessions.get(digest);
    // A process that did not see the turn start cannot say what it was shown: nothing is accepted.
    return call === undefined ? null : { itemId: call.itemId, shown: [], startedMs: 0 };
  }

  /** A turn ended: what it was for is judged, and the calls that may go out now are answered. */
  ended(context: RoomContext, sessionId: string, ended: EndedWorkTurn): Promise<RoomDelivery[]> {
    return this.inOrder(() => this.endedNow(context, sessionId, ended));
  }

  private async endedNow(
    context: RoomContext,
    sessionId: string,
    ended: EndedWorkTurn,
  ): Promise<RoomDelivery[]> {
    // The owner's stop holds at once; a turn whose command still runs goes on by itself. Its words
    // go out with what it called now, so its names are judged now, on the records as its end would
    // leave them: the end may be judged after a later turn began, or be replaced by that turn's end
    // (pli_5258517c). It is held first, so a names write that fails loses no end. That write also
    // records that the turn waits for what it started, so rule 2 does not send it up (pli_cd30d7e1).
    if (ended.background && ended.end.kind === "normal") {
      this.held.hold(sessionId, ended, this.ports.now(), context);
      await this.held.saving(sessionId, () => this.save(context, sessionId, ended, "names"));
    } else await this.judge(context, sessionId, ended, "whole");
    return this.dueAfterCutOffs();
  }

  /**
   * Turns cut off before are settled first; a repository still owed gives out nothing yet. When they
   * cannot be settled, nothing goes out, the failure is said, and the next look tries again: a call
   * held back without a word is the miss pli_14bd4574 could not trace.
   */
  private async dueAfterCutOffs(): Promise<RoomDelivery[]> {
    // A process the app no longer asks for the turns looks at nothing: what it gave would be
    // dropped, while its lines said the calls went out (pli_3c8d04bb). The core link said so once.
    if (!this.ports.handsOut()) return [];
    const judge = (context: RoomContext, id: string, ended: EndedWorkTurn) =>
      this.judge(context, id, ended, "held");
    // Each look says what it read and how long it took, a failed one too (pli_0f27aa00).
    const timer = new LookTimer(() => this.ports.now());
    let held: ReadonlySet<string>;
    try {
      await judgeHeldEndsBehindCalls(this.ports, this.held, judge);
      held = await this.cutOffs.settle();
    } catch (error) {
      this.ports.lookFailed?.(error);
      this.ports.looked?.(timer.ended());
      return [];
    }
    timer.settled();
    const { calls, ...read } = await this.deliveries.due(held);
    this.ports.looked?.(timer.ended({ ...read, held: held.size, given: calls.length }));
    return calls;
  }

  /** Nothing the session's last turn started runs any more, and no new turn began. */
  backgroundEnded(context: RoomContext, sessionId: string): Promise<RoomDelivery[]> {
    return this.inOrder(() => this.backgroundEndedNow(context, sessionId));
  }

  private async backgroundEndedNow(
    context: RoomContext,
    sessionId: string,
  ): Promise<RoomDelivery[]> {
    const ended = this.held.get(sessionId);
    const root = context.repositoryRoot;
    const running = this.ports.runs(sessionId);
    if (ended !== undefined && !running)
      await this.held.saving(sessionId, () => this.judge(context, sessionId, ended, "held"));
    // Every other wait of this agent here ends too: its record is woken, unless a turn for it runs
    // now, whose own end is judged (Bora, #1057).
    const current = running ? (this.turns.get(sessionId)?.itemId ?? null) : null;
    if (root !== undefined) await endWatchedWaits(this.ports, root, partyOf(context), current);
    return running ? [] : this.dueAfterCutOffs();
  }

  /** Saves the part of a turn's end that is due ({@link TurnEndPart}). */
  private async save(
    context: RoomContext,
    sessionId: string,
    ended: EndedWorkTurn,
    part: TurnEndPart,
  ): Promise<void> {
    const root = context.repositoryRoot;
    if (root === undefined) return;
    const turn = await this.turnOf(root, context, sessionId);
    const provider = context.provider === undefined ? {} : { provider: context.provider };
    const at = { root, sessionId, agent: partyOf(context), team: context.team, turn, ...provider };
    const input = this.held.inputOf(sessionId, part);
    const words = callWords(ended, addressedBy(context.team, at.agent.agentId));
    const { said, waited } = await this.words.saved(this.ports, at, words, part, () =>
      saveTurnEnd(this.ports, at, ended, part, input),
    );
    if (part === "names") this.held.namesSaved(sessionId, said, waited);
  }

  private async judge(
    context: RoomContext,
    sessionId: string,
    ended: EndedWorkTurn,
    part: Exclude<TurnEndPart, "names">,
  ): Promise<void> {
    // Kept until it is saved, so an end that is tried again is the same turn's.
    const over = () => {
      this.held.drop(sessionId);
      this.turns.delete(sessionId);
    };
    await this.save(context, sessionId, ended, part);
    over();
  }

  /** The owner pressed stop while no turn ran. */
  stopped(context: RoomContext, ordered = true): Promise<void> {
    return this.inOrder(() => this.stoppedNow(context, ordered));
  }

  private async stoppedNow(context: RoomContext, ordered = true): Promise<void> {
    if (context.repositoryRoot === undefined) return;
    await this.ports.move(context.repositoryRoot, (ledger) =>
      ownerStopped(ledger, partyOf(context), ordered),
    );
  }

  /** The records of this agent here that wait for the owner, for the turn the owner's word starts. */
  async waitingForOwner(context: RoomContext): Promise<string[]> {
    if (context.repositoryRoot === undefined) return [];
    const ledger = await this.ports.ledger(context.repositoryRoot);
    return workOf(ledger, partyOf(context)).waitingForOwner.map((record) =>
      ownerLine(record, ledger.causes.get(record.itemId)),
    );
  }

  /** The app came back and says which sessions run ({@link CutOffTurns}). */
  cutOff(sessions: WatchedSessions): Promise<RoomDelivery[]> {
    return this.inOrder(async () => {
      this.cutOffs.owe(sessions);
      return this.dueAfterCutOffs();
    });
  }

  /** How the session host says a call went; false when the core has no such call. */
  reported(report: TurnReport): Promise<boolean> {
    return this.inOrder(() => this.reportedNow(report));
  }

  private async reportedNow(report: TurnReport): Promise<boolean> {
    const call = callOf(report.deliveryId);
    if (call === null) return false;
    const { sessionId } = report;
    if (sessionId !== null && report.outcome !== "written" && !this.ports.runs(sessionId))
      this.turns.delete(sessionId);
    for await (const [root, { records }] of readable(this.ports)) {
      const record = records.get(call.itemId);
      if (record === undefined || call.revision > record.revision) continue;
      if (report.outcome === "written") {
        await this.deliveries.recorded(
          root,
          call,
          await this.ports.sessionDigest(report.sessionId!),
        );
        return true;
      }
      const code = report.outcome === "unknown" ? "unknown" : report.code!;
      await callMissed(this.ports, root, call, code, record.with);
      return true;
    }
    return false;
  }

  /** The sender of a turn this process made, as its envelope names it; null for Lervo's own. */
  senderOf(deliveryId: string): DeliverySender | null {
    return this.deliveries.senderOf(deliveryId);
  }

  /** {@link recordedSenders} */
  sentBy(texts: readonly (string | null)[]): Promise<(string | null)[]> {
    return recordedSenders(this.ports, texts);
  }

  /** Of an agent's sessions in a conversation, the one whose turn was recorded last. */
  lastWorked(
    workspaceId: string,
    _agentId: string,
    sessions: readonly string[],
  ): Promise<string | null> {
    return this.inOrder(async () => {
      const root = (await this.ports.contextOf(workspaceId))?.repositoryRoot;
      if (root === undefined) return null;
      return lastWorked(this.ports, await this.ports.ledger(root), sessions);
    });
  }

  /** The next time records move by themselves ({@link nextRecordTime}). */
  nextReset(): Promise<string | null> {
    return this.inOrder(() => nextRecordTime(this.ports));
  }

  /** Every call that may go out now, one for each agent's conversation. */
  due(): Promise<RoomDelivery[]> {
    return this.inOrder(() => this.dueAfterCutOffs());
  }
}
