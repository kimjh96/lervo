// Between a conversation's turns and the work records (ADR-0700): an owner's message becomes a
// record, a turn's end is judged for the record it was for, and the records that call agents become
// turns. Text calls nobody. What must outlive the process is in the ledger; this keeps in memory
// only what a turn is for, what it was shown, and the last words of each agent.
import {
  endWorkTurn,
  ownerStopped,
  ownerWrote,
  partyKey,
  sameParty,
  shownResults,
  type WorkAgent,
  type WorkCall,
  type WorkLedger,
  type WorkRecord,
  type WorkTurnEnding,
} from "@lervo/repository-knowledge";

import type { TurnReport, WatchedSessions } from "./core-link-turn-push.js";
import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import { ownerLine } from "./work-call-text.js";
import { callOf, readable, WorkDeliveries, type WorkRoomPorts } from "./work-room-deliveries.js";

export { deliveryIdOf, type WorkRoomPorts } from "./work-room-deliveries.js";

export interface EndedWorkTurn {
  readonly end: WorkTurnEnding;
  readonly text: string | null;
  /** A command or a subagent the turn started still runs, so the turn has not ended yet. */
  readonly background: boolean;
}

interface Turn {
  readonly itemId: string;
  readonly shown: readonly { readonly itemId: string; readonly revision: number }[];
  readonly startedMs: number;
}

const partyOf = (context: RoomContext): WorkAgent => ({
  kind: "agent",
  agentId: context.agentId,
  workspaceId: context.workspaceId,
});

export class WorkRoom {
  private readonly turns = new Map<string, Turn>();
  private readonly waitingEnds = new Map<string, EndedWorkTurn>();
  private readonly messages = new Map<string, string>();

  /** Settles when everything that arrived before is done: what arrives is handled in order. */
  private last: Promise<unknown> = Promise.resolve();

  private readonly deliveries: WorkDeliveries;

  constructor(private readonly ports: WorkRoomPorts) {
    this.deliveries = new WorkDeliveries(ports, this.messages, (sessionId) =>
      this.waitingEnds.has(sessionId),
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
    itemId = this.ports.newItemId(),
  ): Promise<void> {
    return this.inOrder(() => this.ownerWroteNow(context, sessionId, busy, itemId));
  }

  private async ownerWroteNow(
    context: RoomContext,
    sessionId: string,
    busy: boolean,
    itemId: string,
  ): Promise<void> {
    const root = context.repositoryRoot;
    if (root === undefined) return;
    // A core that stopped after it wrote the record, and before it noted that, does not repeat it.
    if ((await this.ports.ledger(root)).records.has(itemId)) return;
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
        });
      },
      this.digestOf(context, sessionId),
    );
    if (!move.ok) return;
    const started = move.events.some(({ type }) => type === "plan.work.called");
    if (started) await this.start(root, sessionId, move.itemId);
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
    await this.record(root, call, this.digestOf(context, sessionId));
    await this.start(root, sessionId, call.itemId);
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
    const digest = this.digestOf(context, sessionId);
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
    if (ended.text !== null) this.messages.set(partyKey(partyOf(context)), ended.text);
    // The owner's stop holds at once; a turn whose command still runs goes on by itself.
    if (ended.background && ended.end.kind === "normal") this.waitingEnds.set(sessionId, ended);
    else await this.judge(context, sessionId, ended);
    return this.deliveries.due();
  }

  /** Nothing the session's last turn started runs any more, and no new turn began. */
  backgroundEnded(context: RoomContext, sessionId: string): Promise<RoomDelivery[]> {
    return this.inOrder(() => this.backgroundEndedNow(context, sessionId));
  }

  private async backgroundEndedNow(
    context: RoomContext,
    sessionId: string,
  ): Promise<RoomDelivery[]> {
    const ended = this.waitingEnds.get(sessionId);
    if (ended === undefined || this.ports.runs(sessionId)) return [];
    await this.judge(context, sessionId, ended);
    return this.deliveries.due();
  }

  private async judge(
    context: RoomContext,
    sessionId: string,
    { end }: EndedWorkTurn,
  ): Promise<void> {
    this.waitingEnds.delete(sessionId);
    const root = context.repositoryRoot;
    if (root === undefined) return;
    const turn = await this.turnOf(root, context, sessionId);
    this.turns.delete(sessionId);
    if (turn === null) {
      if (end.kind === "stopped") await this.stoppedNow(context);
      return;
    }
    const changedFiles = await this.ports.changedFiles(sessionId, turn.startedMs);
    await this.ports.move(root, (ledger) =>
      endWorkTurn(ledger, {
        agent: partyOf(context),
        itemId: turn.itemId,
        shown: turn.shown,
        ending: end,
        changedFiles,
      }),
    );
  }

  /** The owner pressed stop while no turn ran. */
  stopped(context: RoomContext): Promise<void> {
    return this.inOrder(() => this.stoppedNow(context));
  }

  private async stoppedNow(context: RoomContext): Promise<void> {
    if (context.repositoryRoot === undefined) return;
    await this.ports.move(context.repositoryRoot, (ledger) =>
      ownerStopped(ledger, partyOf(context)),
    );
  }

  /** The records of this agent here that wait for the owner, for the turn the owner's word starts. */
  async waitingForOwner(context: RoomContext): Promise<string[]> {
    if (context.repositoryRoot === undefined) return [];
    const ledger = await this.ports.ledger(context.repositoryRoot);
    const party = partyOf(context);
    return [...ledger.records.values()]
      .filter((item) => item.state === "open" && item.with.kind === "owner")
      .filter(
        (item) =>
          (item.stopped !== null && sameParty(item.stopped, party)) ||
          sameParty(item.result === null ? item.worker : item.requester, party),
      )
      .map(ownerLine);
  }

  /**
   * The app came back: a turn given out before that no session runs was cut off and follows rule 2.
   * One of which the app cannot tell is not started again, and the owner's list shows it.
   */
  cutOff(sessions: WatchedSessions): Promise<RoomDelivery[]> {
    return this.inOrder(async () => {
      for await (const [root, ledger] of readable(this.ports)) {
        for (const record of ledger.records.values())
          await this.cutOffTurn(root, ledger, record, sessions);
      }
      return this.deliveries.due();
    });
  }

  private async cutOffTurn(
    root: string,
    ledger: WorkLedger,
    record: WorkRecord,
    sessions: WatchedSessions,
  ): Promise<void> {
    const party = record.with;
    if (record.state !== "open" || party.kind !== "agent") return;
    const called = ledger.called.get(record.itemId) ?? 0;
    if (called === 0 || called < record.callRevision) return;
    const context = await this.ports.contextOf(party.workspaceId);
    if (context === null) return;
    const among = (ids: readonly string[]) =>
      ids
        .map((id) => this.ports.digest(context.provider ?? "", id))
        .some((digest) => ledger.sessions.get(digest)?.itemId === record.itemId);
    if (among(sessions.running)) return;
    if (among(sessions.unknown)) {
      await this.missed(root, record, "unknown");
      return;
    }
    await this.ports.move(root, (latest) =>
      endWorkTurn(latest, {
        agent: party,
        itemId: record.itemId,
        shown: [],
        ending: { kind: "cut_off" },
        changedFiles: false,
      }),
    );
  }

  private async missed(
    root: string,
    { itemId, revision }: Pick<WorkCall, "itemId" | "revision">,
    code: string,
  ): Promise<void> {
    await this.ports.move(root, () => ({
      ok: true,
      itemId,
      events: [{ type: "plan.work.undelivered", payload: { itemId, revision, code } }],
    }));
  }

  /** The turns that did not start, or of which that is not known, for the owner's list. */
  undelivered(): Promise<{ itemId: string; code: string }[]> {
    return this.inOrder(async () => {
      const found: { itemId: string; code: string }[] = [];
      for await (const [, { records, undelivered }] of readable(this.ports)) {
        for (const [itemId, { revision, code, final }] of undelivered) {
          const record = records.get(itemId);
          if (final && record?.state === "open" && record.revision === revision)
            found.push({ itemId, code });
        }
      }
      return found;
    });
  }

  /** How the session host says a call went; false when the core has no such call. */
  reported(report: TurnReport): Promise<boolean> {
    return this.inOrder(() => this.reportedNow(report));
  }

  private async reportedNow(report: TurnReport): Promise<boolean> {
    const call = callOf(report.deliveryId);
    if (call === null) return false;
    for await (const [root, { records }] of readable(this.ports)) {
      const record = records.get(call.itemId);
      if (record === undefined || call.revision > record.revision) continue;
      if (report.outcome === "written") {
        const context =
          record.with.kind === "agent" ? await this.ports.contextOf(record.with.workspaceId) : null;
        await this.record(
          root,
          call,
          context === null ? null : this.digestOf(context, report.sessionId!),
        );
        return true;
      }
      await this.missed(root, call, report.outcome === "unknown" ? "unknown" : report.code!);
      return true;
    }
    return false;
  }

  private async record(
    root: string,
    call: Pick<WorkCall, "itemId" | "revision">,
    digest: string | null,
  ): Promise<void> {
    await this.ports.move(
      root,
      (ledger) => ({
        ok: true,
        itemId: call.itemId,
        events:
          call.revision > (ledger.called.get(call.itemId) ?? 0)
            ? [
                {
                  type: "plan.work.called",
                  payload: { ...call, providerSessionDigest: digest },
                },
              ]
            : [],
      }),
      digest,
    );
  }

  /** The earliest reset time of a usage limit that holds an agent and is still to come. */
  nextReset(): Promise<string | null> {
    return this.inOrder(async () => {
      const resets: string[] = [];
      for await (const [, { holds }] of readable(this.ports))
        for (const { reason, until } of holds.values())
          if (reason === "limited" && until !== null && until > this.ports.now())
            resets.push(until);
      return resets.toSorted()[0] ?? null;
    });
  }

  /** Every call that may go out now, one for each agent's conversation. */
  due(): Promise<RoomDelivery[]> {
    return this.inOrder(() => this.deliveries.due());
  }

  private digestOf(context: RoomContext, sessionId: string): string | null {
    return context.provider === undefined ? null : this.ports.digest(context.provider, sessionId);
  }
}
