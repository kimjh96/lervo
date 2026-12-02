// What the exchange budget does with each agent-to-agent delivery (Lervo ADE rooms, "Bounds"):
// send it, hold it, or stop the loop it closes. It is a backstop, never an admission gate: what it
// holds waits in the routing state and goes out as the window slides, or when the owner speaks or
// a decider resumes the loop. A stopped loop holds only its own agents' deliveries.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import { envelopeText, type RoomTurn } from "./room-envelope.js";
import {
  type Admission,
  EXCHANGE_DEPTH,
  ExchangeBudget,
  LOOP_STREAK,
  streakPlanItems,
} from "./room-exchange-budget.js";
import type { ExchangeStop, HeldKind } from "./room-exchange-state.js";
import type { HeldStore } from "./room-held.js";
import { heldDigest } from "./room-held-text.js";
import type { RoomLedger } from "./room-ledger.js";
import { LERVO_SENDER } from "./room-lervo-turn.js";
import { anchorsIn, asksResume, loopDeciders, loopSummaryMessage } from "./room-loop.js";
import type { ProgressEvidence } from "./room-progress-evidence.js";
import { reasonOf } from "./room-routing-state.js";
import type { RoomRoutingStore } from "./room-routing-store.js";
import type { HeldPolicy, WaitedPorts } from "./room-waited-turns.js";
import type { ReadHeldMessage } from "./room-held-text.js";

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

export class ExchangeGate {
  readonly budget: ExchangeBudget;
  /** Why a conversation's held deliveries go, until its window next slides: a resume. */
  private readonly triggers = new Map<string, "owner" | "resume">();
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
    free: (held) => {
      const stop = this.routing.stopOf(held.workspaceId);
      const stopped =
        stop !== undefined &&
        held.fromAgentId !== undefined &&
        stop.agents.includes(held.fromAgentId) &&
        stop.agents.includes(held.agentId);
      if (stopped) return false;
      return reasonOf(held) !== "window" || this.budget.room(held.workspaceId) >= 1;
    },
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
          trigger: this.triggers.get(batch.workspaceId) ?? "window",
          oldestHeldMs: batch.oldestHeldMs,
        },
      );
      if (this.store.waiting(batch.workspaceId) === 0) this.triggers.delete(batch.workspaceId);
    },
  };

  /** The owner's turn: a new exchange, and the conversation's stopped loop resumes. */
  ownerSpoke(context: RoomContext): void {
    this.budget.ownerSpoke(context.workspaceId);
    this.resume(context, "owner");
  }

  /** A turn an event woke ends: the streak starts again, as at a depth of 0. */
  woke(workspaceId: string): void {
    this.budget.restart(workspaceId);
  }

  /**
   * Checks the evidence of progress before a turn's end is routed, when the deliveries it may
   * set off could end the conversation's streak. Null when there is nothing to check.
   */
  prepare(context: RoomContext, text: string): Promise<void> | null {
    const { workspaceId } = context;
    const evidence = this.evidence;
    if (evidence === undefined || this.routing.stopOf(workspaceId) !== undefined) return null;
    if (!this.budget.wantsEvidence(workspaceId)) return null;
    const streak = this.budget.streak(workspaceId);
    const ids = new Set([context.agentId, ...streak.flatMap((entry) => [entry.from, entry.to])]);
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
      sinceMs: Math.min(this.now(), ...streak.map((entry) => entry.atMs)),
      planItems: streakPlanItems([
        ...streak,
        { from: "", to: "", atMs: 0, anchors: anchorsIn(text) },
      ]),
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

  /**
   * A decider's turn that asks to resume its conversation's stopped loop resumes it: the line
   * that says so, and depth starts again. Null for any other turn.
   */
  resumedBy(context: RoomContext, self: TeamAgent, text: string): HostedDecodedEvent[] | null {
    const stop = this.routing.stopOf(context.workspaceId);
    if (stop === undefined || !stop.deciders.includes(self.agentId) || !asksResume(text))
      return null;
    const released = this.store.waiting(context.workspaceId);
    this.resume(context, "resume");
    return [this.notice("room_exchange_resumed", { by: self.displayName, released })];
  }

  private resume(context: RoomContext, trigger: "owner" | "resume"): void {
    const stop = this.routing.stopOf(context.workspaceId);
    if (stop === undefined) return;
    this.routing.holding({ kind: "exchange_resumed", workspaceId: context.workspaceId });
    this.budget.restart(context.workspaceId);
    this.triggers.set(context.workspaceId, trigger);
    this.ledger.released(context, {
      toAgentId: null,
      releasedCount: 0,
      countedCount: 0,
      trigger,
      oldestHeldMs: Math.max(0, this.now() - stop.atMs),
    });
  }

  /** What the exchange does with a delivery from `from` to `to` at `depth`. */
  admit(context: RoomContext, from: string, to: string, depth: number, kind: HeldKind): Admission {
    return this.budget.admit(
      context.workspaceId,
      this.routing.stopOf(context.workspaceId),
      from,
      to,
      depth,
      kind !== "progress",
    );
  }

  /** A delivery went out. */
  sent(context: RoomContext, from: string, to: string, text: string, kind: HeldKind): void {
    this.budget.sent(
      context.workspaceId,
      { from, to, atMs: this.now(), anchors: anchorsIn(text) },
      kind !== "progress",
    );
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
    text: string,
    make: MakeHeld,
    /** The session that spoke, whose transcript holds the message: never guessed from the agent. */
    fromSession: string | undefined,
  ): { events: HostedDecodedEvent[]; deliveries: RoomDelivery[] } {
    const { workspaceId } = context;
    const events: HostedDecodedEvent[] = [];
    const deliveries: RoomDelivery[] = [];
    const stopping = admission === "detect_loop" || admission === "detect_depth";
    const reason =
      admission === "detect_loop" ? "loop" : admission === "detect_depth" ? "depth" : admission;
    const entry = {
      from: self.agentId,
      to: target.agentId,
      atMs: this.now(),
      anchors: anchorsIn(text),
    };
    const streak = stopping ? [...this.budget.endStreak(workspaceId), entry] : [];
    if (reason === "window") this.budget.held(workspaceId, entry, target.reason !== "progress");
    const stop = stopping ? this.stop(context, reason as "loop" | "depth", streak) : undefined;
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
    if (stop !== undefined) {
      events.push(this.stopLine(context, stop, streak.length, waiting));
      deliveries.push(...this.summaries(context, stop, streak, text, waiting));
    }
    return { events, deliveries };
  }

  private stop(
    context: RoomContext,
    reason: "loop" | "depth",
    streak: readonly { from: string; to: string }[],
  ): ExchangeStop {
    const { deciders, noProductOwner } = loopDeciders(context.team, context.leadAgentId);
    const stop: ExchangeStop = {
      workspaceId: context.workspaceId,
      reason,
      atMs: this.now(),
      agents: [...new Set(streak.flatMap((entry) => [entry.from, entry.to]))],
      deciders,
      ...(noProductOwner ? { noProductOwner: true as const } : {}),
    };
    this.routing.holding({ kind: "exchange_stopped", stop });
    this.ledger.paused(context, {
      agentTurnCount: streak.length,
      limit: reason === "depth" ? EXCHANGE_DEPTH : LOOP_STREAK,
      openerAgentId: deciders[0] ?? null,
    });
    return stop;
  }

  private names(context: RoomContext, ids: readonly string[]): string[] {
    return ids.map((id) => context.team.find((agent) => agent.agentId === id)?.displayName ?? id);
  }

  private stopLine(
    context: RoomContext,
    stop: ExchangeStop,
    turns: number,
    waiting: number,
  ): HostedDecodedEvent {
    return this.notice("room_paused", {
      turns,
      limit: stop.reason === "depth" ? EXCHANGE_DEPTH : LOOP_STREAK,
      reason: stop.reason,
      agents: this.names(context, stop.agents).join(", "),
      waiting,
      decider: this.names(context, stop.deciders).join(", "),
    });
  }

  /** The one turn each decider receives: who loops, on what, and how to let them go on. */
  private summaries(
    context: RoomContext,
    stop: ExchangeStop,
    streak: readonly { atMs: number; anchors: readonly string[] }[],
    text: string,
    waiting: number,
  ): RoomDelivery[] {
    const message = loopSummaryMessage({
      reason: stop.reason,
      agents: this.names(context, stop.agents),
      turns: streak.length,
      limit: stop.reason === "depth" ? EXCHANGE_DEPTH : LOOP_STREAK,
      sinceMs: Math.min(...streak.map((entry) => entry.atMs)),
      anchors: [...new Set([...streak.flatMap((entry) => entry.anchors), ...anchorsIn(text)])],
      recent: this.recentOf(context.workspaceId),
      waiting,
      unread: this.unread.get(context.workspaceId) ?? [],
      noProductOwner: stop.noProductOwner === true,
    });
    return stop.deciders.map((agentId) => {
      const deliveryId = this.newId();
      this.routing.made({ deliveryId, depth: 0, from: LERVO_SENDER });
      return {
        deliveryId,
        workspaceId: context.workspaceId,
        agentId,
        sessionId: this.sessionOf(context, agentId),
        text: envelopeText({
          from: LERVO_SENDER,
          role: "Coordination",
          message,
          recent: [],
          reason: "lervo",
        }),
      };
    });
  }
}
