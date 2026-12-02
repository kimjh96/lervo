// Between a conversation's turns and the work records (ADR-0700): an owner's message becomes a
// record, a turn's end is judged for the record it was for, and the records that call agents become
// turns. Text calls nobody. What must outlive the process is in the ledger; this keeps in memory
// only what a turn is for, what it was shown, and the last words of each agent.
import {
  endWorkTurn,
  ownerStopped,
  ownerWrote,
  partyKey,
  pendingWorkCalls,
  sameParty,
  type WorkAgent,
  type WorkCall,
  type WorkLedger,
  type WorkMove,
  type WorkParty,
  type WorkRecord,
  type WorkTurnEnding,
} from "@lervo/repository-knowledge";

import type { TurnReport } from "./core-link-turn-push.js";
import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import { ownerLine, workCallText, type WorkCallMessage } from "./work-call-text.js";

export interface WorkRoomPorts {
  /** The repositories whose records this host serves. */
  roots(): Promise<readonly string[]>;
  ledger(root: string): Promise<WorkLedger>;
  /** Decides a move from the latest records and writes all of it, or none. */
  move(
    root: string,
    decide: (ledger: WorkLedger) => WorkMove,
    providerSessionDigest?: string | null,
  ): Promise<WorkMove>;
  /** What the core knows of a conversation, or null when it cannot be loaded. */
  contextOf(workspaceId: string): Promise<RoomContext | null>;
  /** Whether a turn of the session runs. */
  runs(sessionId: string): boolean;
  /** Whether the session's agent made a commit of its own that changes files in this turn. */
  changedFiles(sessionId: string, sinceMs: number): Promise<boolean>;
  /** The last message of the session's agent, from its transcript. */
  lastMessage(sessionId: string): Promise<string | null>;
  newItemId(): string;
  digest(provider: string, sessionId: string): string;
  now(): string;
}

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

const DELIVERY = /^wrk_([a-f0-9]{24})_([1-9][0-9]{0,8})$/u;

/** The same turn has the same ID in every process and after every restart. */
export function deliveryIdOf({ itemId, revision }: Pick<WorkCall, "itemId" | "revision">): string {
  return `wrk_${itemId.slice("pli_".length)}_${revision}`;
}

export function callOf(deliveryId: string): Pick<WorkCall, "itemId" | "revision"> | null {
  const match = DELIVERY.exec(deliveryId);
  return match === null ? null : { itemId: `pli_${match[1]!}`, revision: Number(match[2]) };
}

const partyOf = (context: RoomContext): WorkAgent => ({
  kind: "agent",
  agentId: context.agentId,
  workspaceId: context.workspaceId,
});

/** The results a turn for this record is shown. */
function resultsFor(ledger: WorkLedger, record: WorkRecord): WorkRecord[] {
  return [...ledger.records.values()].filter(
    (item) =>
      item.parentId === record.itemId &&
      item.state === "open" &&
      item.result !== null &&
      sameParty(item.with, record.with),
  );
}

export class WorkRoom {
  private readonly turns = new Map<string, Turn>();
  private readonly waitingEnds = new Map<string, EndedWorkTurn>();
  private readonly messages = new Map<string, string>();

  constructor(private readonly ports: WorkRoomPorts) {}

  /** The owner wrote to the agent of a session: the record of it, and the turn it starts. */
  async ownerWrote(context: RoomContext, sessionId: string): Promise<void> {
    const root = context.repositoryRoot;
    if (root === undefined) return;
    const agent = partyOf(context);
    const running = this.ports.runs(sessionId) ? await this.turnOf(root, context, sessionId) : null;
    const move = await this.ports.move(
      root,
      (ledger) => {
        const other = running === null ? undefined : ledger.records.get(running.itemId);
        return ownerWrote(ledger, {
          agent,
          itemId: this.ports.newItemId(),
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
  async began(context: RoomContext, sessionId: string, deliveryId: string): Promise<void> {
    const call = callOf(deliveryId);
    const root = context.repositoryRoot;
    if (call === null || root === undefined) return;
    await this.record(root, call, this.digestOf(context, sessionId));
    await this.start(root, sessionId, call.itemId);
  }

  private async start(root: string, sessionId: string, itemId: string): Promise<void> {
    const ledger = await this.ports.ledger(root);
    const record = ledger.records.get(itemId);
    const shown = record === undefined ? [] : resultsFor(ledger, record);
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
  async ended(
    context: RoomContext,
    sessionId: string,
    ended: EndedWorkTurn,
  ): Promise<RoomDelivery[]> {
    if (ended.text !== null) this.messages.set(partyKey(partyOf(context)), ended.text);
    // The owner's stop holds at once; a turn whose command still runs goes on by itself.
    if (ended.background && ended.end.kind === "normal") this.waitingEnds.set(sessionId, ended);
    else await this.judge(context, sessionId, ended);
    return this.due();
  }

  /** Nothing the session's last turn started runs any more, and no new turn began. */
  async backgroundEnded(context: RoomContext, sessionId: string): Promise<RoomDelivery[]> {
    const ended = this.waitingEnds.get(sessionId);
    if (ended === undefined || this.ports.runs(sessionId)) return [];
    await this.judge(context, sessionId, ended);
    return this.due();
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
      if (end.kind === "stopped") await this.stopped(context);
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
  async stopped(context: RoomContext): Promise<void> {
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

  /** Turns called before that no session runs now were cut off: each follows rule 2. */
  async cutOff(runningSessions: readonly string[]): Promise<RoomDelivery[]> {
    for (const root of await this.ports.roots()) {
      const ledger = await this.ports.ledger(root);
      for (const record of ledger.records.values())
        await this.cutOffTurn(root, ledger, record, runningSessions);
    }
    return this.due();
  }

  private async cutOffTurn(
    root: string,
    ledger: WorkLedger,
    record: WorkRecord,
    runningSessions: readonly string[],
  ): Promise<void> {
    const party = record.with;
    if (record.state !== "open" || party.kind !== "agent") return;
    const called = ledger.called.get(record.itemId) ?? 0;
    if (called === 0 || called < record.callRevision) return;
    const context = await this.ports.contextOf(party.workspaceId);
    if (context === null) return;
    const digests = runningSessions.map((id) => this.ports.digest(context.provider ?? "", id));
    const runs = digests.some((digest) => ledger.sessions.get(digest)?.itemId === record.itemId);
    if (runs) return;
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

  /** How the session host says a call went; false when the core has no such call. */
  async reported(report: TurnReport): Promise<boolean> {
    const call = callOf(report.deliveryId);
    if (call === null) return false;
    for (const root of await this.ports.roots()) {
      const record = (await this.ports.ledger(root)).records.get(call.itemId);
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
      const code = report.outcome === "unknown" ? "unknown" : report.code!;
      await this.ports.move(root, () => ({
        ok: true,
        itemId: call.itemId,
        events: [{ type: "plan.work.undelivered", payload: { ...call, code } }],
      }));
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

  /** Every call that may go out now, one for each agent's conversation. */
  async due(): Promise<RoomDelivery[]> {
    const made: RoomDelivery[] = [];
    for (const root of await this.ports.roots()) {
      const ledger = await this.ports.ledger(root);
      const taken = new Set<string>();
      for (const call of pendingWorkCalls(ledger, this.ports.now())) {
        const key = partyKey(call.agent);
        if (taken.has(key)) continue;
        const turn = await this.deliveryOf(ledger, call);
        if (turn === null) continue;
        taken.add(key);
        made.push(turn);
      }
    }
    return made;
  }

  private async deliveryOf(ledger: WorkLedger, call: WorkCall): Promise<RoomDelivery | null> {
    const context = await this.ports.contextOf(call.agent.workspaceId);
    if (context === null) return null;
    const sessionId = context.sessions.get(call.agent.agentId) ?? null;
    if (sessionId !== null && (this.ports.runs(sessionId) || this.waitingEnds.has(sessionId)))
      return null;
    const by = ledger.causedBy.get(call.itemId);
    const causing = by === undefined ? null : await this.sessionOf(by);
    // The turn that made the call is still writing; its last message goes with it.
    if (causing !== null && causing !== sessionId && this.ports.runs(causing)) return null;
    const record = ledger.records.get(call.itemId)!;
    return {
      deliveryId: deliveryIdOf(call),
      workspaceId: call.agent.workspaceId,
      agentId: call.agent.agentId,
      sessionId,
      text: workCallText({
        ledger,
        record,
        shown: resultsFor(ledger, record),
        message: await this.messageOf(by, causing, call),
        nameOf: (party) => nameOf(context, party),
      }),
    };
  }

  private async sessionOf(party: WorkParty): Promise<string | null> {
    if (party.kind === "owner") return null;
    const context = await this.ports.contextOf(party.workspaceId);
    return context?.sessions.get(party.agentId) ?? null;
  }

  private async messageOf(
    by: WorkParty | undefined,
    causing: string | null,
    call: WorkCall,
  ): Promise<WorkCallMessage> {
    const own = by === undefined || by.kind === "owner" || sameParty(by, call.agent);
    if (own) return { from: null, text: "Lervo gives you this work again." };
    const text =
      this.messages.get(partyKey(by)) ??
      (causing === null ? null : await this.ports.lastMessage(causing)) ??
      "Lervo could not read the message back. Ask for it on this record if you need it.";
    const context = await this.ports.contextOf(by.workspaceId);
    const member = context?.team.find(({ agentId }) => agentId === by.agentId);
    return {
      from: { name: member?.displayName ?? by.agentId, role: member?.roleName ?? "Agent" },
      text,
    };
  }

  private digestOf(context: RoomContext, sessionId: string): string | null {
    return context.provider === undefined ? null : this.ports.digest(context.provider, sessionId);
  }
}

function nameOf(context: RoomContext, party: WorkParty): string {
  if (party.kind === "owner") return "the owner";
  const member = context.team.find(({ agentId }) => agentId === party.agentId);
  return member?.displayName ?? party.agentId;
}
