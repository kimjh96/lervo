// What the exchange budget does with each agent-to-agent delivery (Lervo ADE rooms, "Bounds"):
// send it, hold it, or stop the loop it closes. It is a backstop, never an admission gate: what it
// holds waits in the routing state and goes out as the window slides, or when the owner speaks or
// a decider resumes the loop. A stopped loop holds only its own agents' deliveries.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import type { RoomTurn } from "./room-envelope.js";
import {
  type Admission,
  EXCHANGE_DEPTH,
  ExchangeBudget,
  STREAK_MS,
  streakPlanItems,
} from "./room-exchange-budget.js";
import { ExchangeLoops } from "./room-exchange-loops.js";
import { agentsOf, type StreakTurn } from "./room-exchange-groups.js";
import type { HeldKind } from "./room-exchange-state.js";
import type { HeldStore } from "./room-held.js";
import { heldDigest } from "./room-held-text.js";
import type { RoomLedger } from "./room-ledger.js";
import { anchorsIn } from "./room-loop.js";
import type { ProgressEvidence } from "./room-progress-evidence.js";
import { reasonOf } from "./room-routing-state.js";
import type { RoomRoutingStore } from "./room-routing-store.js";
import type { HeldPolicy, WaitedPorts } from "./room-waited-turns.js";
import type { ReadHeldMessage } from "./room-held-text.js";
import type { EndedTurn, TurnSeen } from "./room-turn.js";
import { moreWork } from "./room-turn-work.js";

/** Where loop detection reads the evidence of progress, and how held text is read back. */
export interface ExchangePorts {
  readonly evidence?: ProgressEvidence;
  readonly readHeld?: ReadHeldMessage;
}
import type { TeamAgent } from "./workspace-participants.js";

/** How long a turn's routing waits for the evidence of progress before it counts as none. */
export const EVIDENCE_WAIT_MS = 5_000;

type Notice = (code: string, parameters: Record<string, string | number>) => HostedDecodedEvent;

/** A delivery the gate holds: how the exchange makes it, given the hold it carries. */
export type MakeHeld = () => RoomDelivery;

/** What a stopped loop's turns did that Lervo could not judge, for its summary. */
function unjudged(context: RoomContext, streak: readonly StreakTurn[]): string[] {
  const unread = streak.reduce((sum, turn) => sum + (turn.unread ?? 0), 0);
  const unseen = new Set(streak.filter((turn) => turn.unseen === true).map((turn) => turn.from));
  return [
    ...(unread === 0 ? [] : [`${unread} of their commands`]),
    ...context.team
      .filter((agent) => unseen.has(agent.agentId))
      .map((agent) => `what ${agent.displayName}'s calls did`),
  ];
}

export class ExchangeGate {
  readonly budget: ExchangeBudget;
  /** The conversations' stopped loops, each with its own decision. */
  private readonly loops: ExchangeLoops;
  private evidence: ProgressEvidence | undefined;
  private readHeld: ReadHeldMessage | undefined;
  /** Evidence sources a conversation's last check could not read, for its loop's summary. */
  private readonly unread = new Map<string, readonly string[]>();

  constructor(
    private readonly now: () => number,
    private readonly newId: () => string,
    private readonly ledger: RoomLedger,
    private readonly routing: RoomRoutingStore,
    private readonly notice: Notice,
    private readonly recentOf: (workspaceId: string) => readonly RoomTurn[],
    private readonly sessionOf: (context: RoomContext, agentId: string) => string | null,
    private readonly store: HeldStore,
  ) {
    this.budget = new ExchangeBudget(now);
    this.loops = new ExchangeLoops(
      now,
      newId,
      ledger,
      routing,
      notice,
      recentOf,
      sessionOf,
      this.budget,
    );
  }

  /** Where the evidence of progress comes from. */
  observeWith(ports: ExchangePorts): void {
    if (ports.evidence !== undefined) this.evidence = ports.evidence;
    if (ports.readHeld !== undefined) this.readHeld = ports.readHeld;
  }

  /** What a busy session's waited turns share with the exchange: one store, one policy. */
  waitedPorts(): WaitedPorts {
    return {
      store: this.store,
      policy: this.policy,
      readHeld: this.readHeld,
      unreadable: (pending, held) => {
        if (pending.mention !== undefined)
          this.ledger.failed(pending.mention, pending.deliveryId, "held_text_unreadable");
        // An answer the sender owed the receiver is settled, as for a cut-off turn.
        if (held.fromAgentId !== undefined)
          this.routing.settle(held.workspaceId, held.fromAgentId, held.agentId);
      },
    };
  }

  /** What the exchange decides of what it held, as the held store releases it. */
  readonly policy: HeldPolicy = {
    // A loop's deliveries wait for that loop's decision alone; the window's, for room in it,
    // and never past a loop their agents are in.
    free: (held) => {
      if (reasonOf(held) === "loop" || reasonOf(held) === "depth") return !this.loops.stands(held);
      const pair =
        held.fromAgentId !== undefined &&
        this.loops.loopFor(held.workspaceId, held.fromAgentId, held.agentId) !== undefined;
      return !pair && this.budget.room(held.workspaceId) >= 1;
    },
    // What a resume or the owner's turn releases starts its chain again.
    resets: (workspaceId) => this.loops.trigger(workspaceId) !== undefined,
    released: (batch) => {
      if (batch.released > 0) this.budget.released(batch.workspaceId);
      this.ledger.released(
        {
          workspaceId: batch.workspaceId,
          ...(batch.repositoryRoot === undefined ? {} : { repositoryRoot: batch.repositoryRoot }),
        },
        {
          toAgentId: batch.agentId,
          releasedCount: batch.released,
          countedCount: batch.counted,
          trigger: this.loops.trigger(batch.workspaceId) ?? "window",
          oldestHeldMs: batch.oldestHeldMs,
        },
      );
      if (this.store.waiting(batch.workspaceId) === 0) this.loops.settled(batch.workspaceId);
    },
  };

  /** The owner's turn: a new exchange, and the conversation's stopped loop resumes. */
  ownerSpoke(context: RoomContext): void {
    this.budget.ownerSpoke(context.workspaceId);
    this.loops.ownerSpoke(context);
  }

  /** A turn an event woke ends: the streak starts again, as at a depth of 0. */
  woke(workspaceId: string): void {
    this.budget.restart(workspaceId);
  }

  /** Judges what a turn's calls did so far: a change takes turns out of the streak at once. */
  worked(context: RoomContext, work: TurnSeen): void {
    const { workspaceId, agentId } = context;
    for (const { report, atMs } of work.calls.splice(0)) {
      const did = this.budget.work.judge(workspaceId, agentId, report, atMs);
      work.did = moreWork(work.did, did);
      if (did === "changed") this.budget.changed(workspaceId, agentId, atMs);
    }
  }

  /**
   * The turn as the streak counts it, reaching no one yet; null when it does not count: it
   * changed something, or this process did not see it begin.
   */
  counted(context: RoomContext, ended: EndedTurn): StreakTurn | null {
    const { workspaceId, agentId } = context;
    const { work } = ended;
    if (work === undefined) return null;
    this.worked(context, work);
    if (work.did === "changed" || this.budget.finished(workspaceId, agentId, work.beganMs))
      return null;
    return {
      turn: this.budget.nextTurn(),
      from: agentId,
      to: [],
      beganMs: work.beganMs,
      atMs: this.now(),
      anchors: anchorsIn(ended.text),
      idle: work.did === "nothing",
      ...(work.unseen ? { unseen: true as const } : {}),
      ...(work.unread > 0 ? { unread: work.unread } : {}),
    };
  }

  /** The depth the turn's deliveries go on from: finished work starts a chain at its limit again. */
  depth(context: RoomContext, ended: EndedTurn, targets: readonly string[]): number {
    const { workspaceId, agentId } = context;
    this.budget.reached(workspaceId, agentId, ended.depth);
    const restarts =
      ended.depth >= EXCHANGE_DEPTH &&
      this.budget.restartsChain(workspaceId, [agentId, ...targets]);
    return restarts ? 0 : ended.depth;
  }

  /**
   * Checks the evidence of progress before a turn's end is routed, when the deliveries it may
   * set off could close a loop or pass the depth. Null when there is nothing to check.
   */
  prepare(
    context: RoomContext,
    ended: EndedTurn,
    targets: readonly string[],
  ): Promise<void> | null {
    const { workspaceId } = context;
    const evidence = this.evidence;
    const counted = this.counted(context, ended);
    const turn = counted === null ? null : { ...counted, to: targets };
    // Checked while another loop stands too: agents that work never join a loop's count.
    if (evidence === undefined || !this.budget.wantsEvidence(workspaceId, turn, ended.depth))
      return null;
    const streak = [...this.budget.streak(workspaceId), ...(turn === null ? [] : [turn])];
    const ids = new Set([context.agentId, ...targets, ...agentsOf(streak)]);
    const query = {
      ...(context.repositoryRoot === undefined ? {} : { repositoryRoot: context.repositoryRoot }),
      workspaceId,
      agents: [...ids].map((agentId) => ({
        agentId,
        sessions: [
          ...new Set([
            ...(context.agentSessions?.get(agentId) ?? []),
            ...[context.sessions.get(agentId)].filter((id): id is string => id !== undefined),
          ]),
        ],
      })),
      // A commit made in a turn comes before the message that reports it.
      sinceMs: Math.min(this.now() - STREAK_MS, ...streak.map((each) => each.beganMs)),
      planItems: streakPlanItems([...streak, { anchors: anchorsIn(ended.text) }]),
    };
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), EVIDENCE_WAIT_MS);
    });
    return Promise.race([evidence(query).catch(() => null), late])
      .then((found) => {
        if (found === null) {
          this.unread.set(workspaceId, ["the progress evidence (the check did not finish)"]);
          return;
        }
        this.unread.set(workspaceId, found.unread);
        this.budget.progressed(workspaceId, found);
      })
      .finally(() => clearTimeout(timer));
  }

  /** A decider's turn that asks to resume the loops it decides resumes them; null otherwise. */
  resumedBy(context: RoomContext, self: TeamAgent, text: string): HostedDecodedEvent[] | null {
    return this.loops.resumedBy(context, self, text, () => this.store.waiting(context.workspaceId));
  }

  /** What the exchange does with a delivery from `from` to `to` at `depth`. */
  admit(
    context: RoomContext,
    from: string,
    to: string,
    depth: number,
    turn: StreakTurn | null,
  ): Admission {
    const { workspaceId } = context;
    const stop = this.loops.loopFor(workspaceId, from, to);
    return this.budget.admit(workspaceId, stop, from, to, depth, turn);
  }

  /** The turn reached `to`, now or once the window slides: it counts once. */
  reach(context: RoomContext, turn: StreakTurn | null, to: string): StreakTurn | null {
    return this.budget.reach(context.workspaceId, turn, to);
  }

  /** A delivery went out. */
  sent(context: RoomContext): void {
    this.budget.sent(context.workspaceId);
  }

  /** A delivery that crossed to another conversation takes its place in the window. */
  crossed(context: RoomContext): void {
    this.budget.released(context.workspaceId);
  }

  /**
   * Holds a delivery the exchange did not send, and stops the loop it closes when it closes one.
   * The delivery is made with its hold, so its mention is recorded and its answer owed now.
   */
  hold(
    context: RoomContext,
    admission: Exclude<Admission, "send">,
    self: TeamAgent,
    target: { agentId: string; reason: HeldKind },
    ended: EndedTurn,
    /** The turn as the streak counts it, or null when it does not. */
    counted: StreakTurn | null,
    make: MakeHeld,
  ): { events: HostedDecodedEvent[]; deliveries: RoomDelivery[] } {
    const { workspaceId } = context;
    const { text } = ended;
    // The session that spoke, whose transcript holds the message: never guessed from the agent.
    const fromSession = ended.sessionId;
    const events: HostedDecodedEvent[] = [];
    const deliveries: RoomDelivery[] = [];
    const stopping = admission === "detect_loop" || admission === "detect_depth";
    const reason =
      admission === "detect_loop" ? "loop" : admission === "detect_depth" ? "depth" : admission;
    const last = counted ?? {
      turn: this.budget.nextTurn(),
      from: self.agentId,
      to: [],
      beganMs: this.now(),
      atMs: this.now(),
      anchors: anchorsIn(text),
      idle: false,
    };
    const streak = stopping
      ? this.budget.endLoop(workspaceId, last, target.agentId, reason === "depth")
      : [];
    const stopped = stopping
      ? this.loops.stop(context, reason as "loop" | "depth", streak, text, [
          ...(this.unread.get(workspaceId) ?? []),
          ...unjudged(context, streak),
        ])
      : undefined;
    const loopId =
      stopped?.stop.loopId ?? this.loops.loopFor(workspaceId, self.agentId, target.agentId)?.loopId;
    const toSession = this.sessionOf(context, target.agentId);
    const delivery = make();
    const coalesced = this.store.hold(
      delivery,
      {
        sessionId: toSession,
        workspaceId,
        agentId: target.agentId,
        holder: this.routing.holder,
        reason,
        // The digest of the sender's message alone finds it in its transcript after a restart.
        digest: heldDigest(text),
        fromAgentId: self.agentId,
        fromRole: self.roleName,
        ...(fromSession === undefined ? {} : { fromSessionId: fromSession }),
        kind: target.reason,
        ...(reason !== "window" && loopId !== undefined ? { loopId } : {}),
      },
      this.now(),
    );
    const waiting = this.store.waiting(workspaceId);
    const agent = context.team.find((item) => item.agentId === target.agentId);
    events.push(
      this.notice("room_exchange_held", { waiting, agent: agent?.displayName ?? "", reason }),
    );
    if (!this.routing.saved()) events.push(this.notice("room_exchange_unsaved", { waiting }));
    this.ledger.held(context, {
      fromAgentId: self.agentId,
      toAgentId: target.agentId,
      reason,
      waitingCount: waiting,
      coalesced,
    });
    if (stopped !== undefined) {
      events.push(stopped.line(waiting));
      deliveries.push(...stopped.summaries(waiting));
    }
    return { events, deliveries };
  }
}
