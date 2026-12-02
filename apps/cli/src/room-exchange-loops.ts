// The loops the exchange stopped in a conversation (Lervo ADE rooms, "Bounds"): each with its own
// agents, decision, and held deliveries, so a second loop never overwrites the first and one
// loop's decision releases only what it held. A loop resumes on the owner's turn, or on the
// resume line of its decider: the product owner when one is hired, else a lead outside the loop.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import { envelopeText, type RoomTurn } from "./room-envelope.js";
import { EXCHANGE_DEPTH, type ExchangeBudget, LOOP_STREAK } from "./room-exchange-budget.js";
import type { ExchangeStop } from "./room-exchange-state.js";
import type { RoomLedger } from "./room-ledger.js";
import { LERVO_SENDER } from "./room-lervo-turn.js";
import { anchorsIn, asksResume, loopDeciders, loopSummaryMessage } from "./room-loop.js";
import type { HeldFor } from "./room-routing-state.js";
import type { RoomRoutingStore } from "./room-routing-store.js";
import type { TeamAgent } from "./workspace-participants.js";

type Notice = (code: string, parameters: Record<string, string | number>) => HostedDecodedEvent;

/** One delivery of the streak a loop closes. */
interface LoopEntry {
  readonly from: string;
  readonly to: string;
  readonly atMs: number;
  readonly anchors: readonly string[];
}

export class ExchangeLoops {
  /** Why a conversation's held deliveries go, until they have all gone: a resume. */
  private readonly triggers = new Map<string, "owner" | "resume">();

  constructor(
    private readonly now: () => number,
    private readonly newId: () => string,
    private readonly ledger: RoomLedger,
    private readonly routing: RoomRoutingStore,
    private readonly notice: Notice,
    private readonly recentOf: (workspaceId: string) => readonly RoomTurn[],
    private readonly sessionOf: (context: RoomContext, agentId: string) => string | null,
    private readonly budget: ExchangeBudget,
  ) {}

  /** The stopped loop of the conversation that both agents are in, or undefined. */
  loopFor(workspaceId: string, from: string, to: string): ExchangeStop | undefined {
    return this.routing
      .stopsOf(workspaceId)
      .find((stop) => stop.agents.includes(from) && stop.agents.includes(to));
  }

  /** Whether the loop that holds a delivery still stands, so the delivery waits. */
  stands(held: HeldFor): boolean {
    if (held.loopId !== undefined)
      return this.routing.stopsOf(held.workspaceId).some((stop) => stop.loopId === held.loopId);
    return (
      held.fromAgentId !== undefined &&
      this.loopFor(held.workspaceId, held.fromAgentId, held.agentId) !== undefined
    );
  }

  /** What a resume released and has not finished releasing, or undefined. */
  trigger(workspaceId: string): "owner" | "resume" | undefined {
    return this.triggers.get(workspaceId);
  }

  /** Every held delivery of the conversation went out: its resume is over. */
  settled(workspaceId: string): void {
    this.triggers.delete(workspaceId);
  }

  /**
   * Stops the loop `streak` closes: records it, and answers its room line and the summary turn of
   * each agent it informs.
   */
  stop(
    context: RoomContext,
    reason: "loop" | "depth",
    streak: readonly LoopEntry[],
    text: string,
    unread: readonly string[],
  ): {
    stop: ExchangeStop;
    line: (waiting: number) => HostedDecodedEvent;
    summaries: (waiting: number) => RoomDelivery[];
  } {
    const agents = [...new Set(streak.flatMap((entry) => [entry.from, entry.to]))];
    const { deciders, informed, noProductOwner } = loopDeciders(context.team, context.leadAgentId);
    const stop: ExchangeStop = {
      loopId: this.newId(),
      workspaceId: context.workspaceId,
      reason,
      atMs: this.now(),
      agents,
      deciders,
      informed,
      ...(noProductOwner ? { noProductOwner: true as const } : {}),
    };
    this.routing.holding({ kind: "exchange_stopped", stop });
    const limit = reason === "depth" ? EXCHANGE_DEPTH : LOOP_STREAK;
    this.ledger.paused(context, {
      agentTurnCount: streak.length,
      limit,
      openerAgentId: informed[0] ?? null,
    });
    const names = (ids: readonly string[]) =>
      ids.map((id) => context.team.find((agent) => agent.agentId === id)?.displayName ?? id);
    return {
      stop,
      line: (waiting) =>
        this.notice("room_paused", {
          turns: streak.length,
          limit,
          reason,
          agents: names(agents).join(", "),
          waiting,
          decider: deciders.length === 0 ? "The owner" : names(deciders).join(", "),
        }),
      summaries: (waiting) => {
        const message = loopSummaryMessage({
          reason,
          agents: names(agents),
          turns: streak.length,
          limit,
          sinceMs: Math.min(...streak.map((entry) => entry.atMs)),
          anchors: [...new Set([...streak.flatMap((entry) => entry.anchors), ...anchorsIn(text)])],
          recent: this.recentOf(context.workspaceId),
          waiting,
          unread,
          noProductOwner,
          resumes: deciders.length > 0,
          fromInside: noProductOwner && deciders.some((id) => agents.includes(id)),
        });
        return informed.map((agentId) => this.summary(context, agentId, message));
      },
    };
  }

  private summary(context: RoomContext, agentId: string, message: string): RoomDelivery {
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
  }

  /**
   * A decider's turn that asks to resume resumes the loops it decides: the line that says so.
   * A lead inside the loop, or any agent but a loop's decider, is not heard. Null for any other
   * turn.
   */
  resumedBy(
    context: RoomContext,
    self: TeamAgent,
    text: string,
    waiting: () => number,
  ): HostedDecodedEvent[] | null {
    const decided = this.routing
      .stopsOf(context.workspaceId)
      .filter((stop) => stop.deciders.includes(self.agentId));
    if (decided.length === 0 || !asksResume(text)) return null;
    const released = waiting();
    // A lead that resumes its own loop, with no product owner to decide it, is Lervo's debt.
    for (const stop of decided)
      if (stop.noProductOwner === true && stop.agents.includes(self.agentId))
        this.routing.holding({
          kind: "exchange_debt",
          debt: {
            workspaceId: stop.workspaceId,
            loopId: stop.loopId,
            agentId: self.agentId,
            atMs: this.now(),
            ...(context.repositoryRoot === undefined
              ? {}
              : { repositoryRoot: context.repositoryRoot }),
          },
        });
    this.resume(context, "resume", decided);
    return [this.notice("room_exchange_resumed", { by: self.displayName, released })];
  }

  /** The owner's turn resumes every loop of the conversation. */
  ownerSpoke(context: RoomContext): void {
    this.resume(context, "owner", this.routing.stopsOf(context.workspaceId));
  }

  private resume(
    context: RoomContext,
    trigger: "owner" | "resume",
    stops: readonly ExchangeStop[],
  ): void {
    if (stops.length === 0) return;
    this.routing.holding({
      kind: "exchange_resumed",
      workspaceId: context.workspaceId,
      loopIds: stops.map((stop) => stop.loopId),
    });
    this.budget.restart(context.workspaceId);
    this.triggers.set(context.workspaceId, trigger);
    this.ledger.released(context, {
      toAgentId: null,
      releasedCount: 0,
      countedCount: 0,
      trigger,
      oldestHeldMs: Math.max(0, this.now() - Math.min(...stops.map((stop) => stop.atMs))),
    });
  }
}
