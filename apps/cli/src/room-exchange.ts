// What an ended turn sets off in its conversation (Lervo ADE rooms, "Routing"): a delivery for
// each agent it mentions, and the answer back to each agent that asked. The exchange budget decides
// whether each goes now or waits, never whether it is lost. The router follows the sessions; the
// exchange decides who a turn reaches.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import { type Crossing, Crossings, crossingText } from "./room-crossing.js";
import type { NoticeOf } from "./room-delivered-turn.js";
import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import {
  deliveryDigest,
  envelopeText,
  interruptedMessage,
  isDeliveredTurn,
  type RoomTurn,
} from "./room-envelope.js";
import { EXCHANGE_DEPTH } from "./room-exchange-budget.js";
import { ExchangeGate } from "./room-exchange-gate.js";
import { HeldStore } from "./room-held.js";
import type { RoomLedger, RoomMention, RoomReceipt } from "./room-ledger.js";
import { mentionedAgents, turnTargets } from "./room-mentions.js";
import type { ExchangePorts } from "./room-exchange-gate.js";
import { type PendingDelivery, reasonOf } from "./room-routing-state.js";
import type { WaitedPorts } from "./room-waited-turns.js";
import type { RoomRoutingStore } from "./room-routing-store.js";
import type { EndedTurn, TurnSeen } from "./room-turn.js";
import type { TeamAgent } from "./workspace-participants.js";

export type { ExchangePorts } from "./room-exchange-gate.js";
export {
  EXCHANGE_DEPTH,
  EXCHANGE_LIMIT,
  EXCHANGE_WINDOW_MS,
  LOOP_LOOKS,
  LOOP_STREAK,
} from "./room-exchange-budget.js";
const RECENT_KEPT = 16;
const OWNER = "Owner";

/** What a turn's end sets off: lines for its conversation, and turns for other agents. */
export interface Routed {
  events: HostedDecodedEvent[];
  deliveries: RoomDelivery[];
}

/** What the process remembers of a conversation's turns. */
interface Room {
  recent: RoomTurn[];
}

export class RoomExchange {
  private readonly rooms = new Map<string, Room>();
  private readonly crossings = new Crossings();
  /** The exchange budget, held deliveries, and stopped loops. */
  private readonly gate: ExchangeGate;

  constructor(
    private readonly now: () => number,
    private readonly newId: () => string,
    private readonly ledger: RoomLedger,
    private readonly routing: RoomRoutingStore,
    private readonly notice: NoticeOf,
    /** The session of an agent's several in the conversation that works now, or null. */
    private readonly working: (
      workspaceId: string,
      agentId: string,
      sessions: readonly string[],
    ) => string | null = () => null,
    /** Where held deliveries wait, shared with a busy session's waited turns. */
    private readonly store: HeldStore = new HeldStore(routing),
  ) {
    this.gate = new ExchangeGate(
      now,
      newId,
      ledger,
      routing,
      notice,
      (workspaceId) => this.recentOf(workspaceId),
      (context, agentId) => this.sessionOf(context, agentId),
      this.store,
    );
  }

  /** What a busy session's waited turns share with the exchange: one store, one policy. */
  waitedPorts(): WaitedPorts {
    return this.gate.waitedPorts();
  }

  /** Where the evidence of progress comes from, and how held text is read back. */
  observeWith(ports: ExchangePorts): void {
    this.gate.observeWith(ports);
  }

  /** Judges what a running turn's calls did so far, so a change counts at once. */
  worked(context: RoomContext, work: TurnSeen): void {
    this.gate.worked(context, work);
  }

  /** The depth of the context's agent's last turn in its conversation. */
  depthOf(context: RoomContext): number {
    return this.gate.budget.depthOf(context.workspaceId, context.agentId);
  }

  /** Checks the evidence of progress a turn's routing needs first; null when it needs none. */
  prepare(context: RoomContext, ended: EndedTurn): Promise<void> | null {
    // Every agent the turn may reach counts: those it mentions, and those it owes an answer.
    const targets = new Set([
      ...mentionedAgents(ended.text, context.team).filter((id) => id !== context.agentId),
      ...this.routing.owedBy(context.workspaceId, context.agentId),
    ]);
    return this.gate.prepare(context, ended, [...targets]);
  }

  /**
   * The session a turn for `agentId` goes to: of the agent's sessions in the conversation, the
   * one that works now; else its last by launch record; null when it has none and joins.
   */
  sessionOf(context: RoomContext, agentId: string): string | null {
    const last = context.sessions.get(agentId) ?? null;
    const several = context.agentSessions?.get(agentId) ?? [];
    const working = several.length > 1 ? this.working(context.workspaceId, agentId, several) : null;
    return working ?? last;
  }

  private room(workspaceId: string): Room {
    let room = this.rooms.get(workspaceId);
    if (room === undefined) {
      room = { recent: [] };
      this.rooms.set(workspaceId, room);
    }
    return room;
  }

  private remember(room: Room, turn: RoomTurn): void {
    const last = room.recent.at(-1);
    // The owner's turn sent to several agents is one turn.
    if (last?.speaker === turn.speaker && last.text === turn.text) return;
    room.recent.push(turn);
    if (room.recent.length > RECENT_KEPT) room.recent.splice(0, room.recent.length - RECENT_KEPT);
  }

  /** The conversation's recent turns as this process remembers them, oldest first. */
  recentOf(workspaceId: string): readonly RoomTurn[] {
    return [...(this.rooms.get(workspaceId)?.recent ?? [])];
  }

  /** The owner's turn starts a new exchange, and resumes stopped loops; a delivered one never. */
  ownerSpoke(context: RoomContext, text: string): void {
    if (isDeliveredTurn(text)) return;
    const room = this.room(context.workspaceId);
    this.remember(room, { speaker: OWNER, text });
    this.gate.ownerSpoke(context);
  }

  /**
   * Routes a turn that ended with a message. A delivered turn is routed once: its caller has
   * claimed its mention in the routing state, and whoever claims second skips the turn.
   */
  route(context: RoomContext, ended: EndedTurn): Routed {
    const events: HostedDecodedEvent[] = [];
    const deliveries: RoomDelivery[] = [];
    const { text } = ended;
    const self = context.team.find((agent) => agent.agentId === context.agentId);
    if (self === undefined) return { events, deliveries };
    const room = this.room(context.workspaceId);
    const recalled = [...room.recent];
    this.remember(room, { speaker: self.displayName, text });
    const mentioned = mentionedAgents(text, context.team).filter((id) => id !== self.agentId);
    // An agent whose mention waits for this agent's next turn is answered by that turn, unless
    // this turn received a message of its own too; what it owes stays for the next turn either way.
    // A mention the exchange holds for this agent is unseen too: its turn never read it.
    const unseen = new Set([
      ...(ended.unseen ?? []),
      ...this.routing.heldPending(context.workspaceId).flatMap(({ heldFor }) => {
        const from = heldFor?.agentId === self.agentId ? heldFor.fromAgentId : undefined;
        return from === undefined || reasonOf(heldFor!) === "busy" ? [] : [from];
      }),
    ]);
    const owed = new Set(
      this.routing
        .owedBy(context.workspaceId, self.agentId)
        .filter((waiting) => !unseen.has(waiting) || ended.seen?.has(waiting) === true),
    );
    const heard = new Set(this.routing.toldBy(context.workspaceId, self.agentId));
    const turn = turnTargets(mentioned, owed, heard, ended.progress === true);
    // Progress stays in its conversation. A waiting agent that a turn here reaches in another
    // conversation, such as the agent that started this sub-conversation, would read a question
    // meant for someone else as a report; it hears when the turn that asks no one ends.
    const targets = turn.targets.filter(
      (target) =>
        target.reason !== "progress" ||
        !this.crossings.crosses(context, target.agentId, ended.started),
    );
    for (const id of turn.settled)
      if (!unseen.has(id)) this.routing.settle(context.workspaceId, self.agentId, id);
    for (const target of targets)
      if (target.reason === "progress")
        this.routing.tell(context.workspaceId, self.agentId, target.agentId);
    // An event the agent waited on woke this turn: its chain starts again. A decider's resume
    // starts it again too, and lets the stopped loop go on.
    if (ended.wake === true) this.gate.woke(context.workspaceId);
    const resumed = this.gate.resumedBy(context, self, text);
    if (resumed !== null) events.push(...resumed);
    const reachable = targets.map((target) => target.agentId);
    const depth = resumed === null ? this.gate.depth(context, ended, reachable) : 0;
    let counted = this.gate.counted(context, ended);
    for (const target of targets) {
      const agent = context.team.find((item) => item.agentId === target.agentId);
      if (agent === undefined) continue;
      // A report goes up to the agent that started this sub-conversation, and the answer to a
      // report goes back down, never joining a copy of the agent here (ADR-0666).
      const crossing = this.crossings.crossing(context, agent.agentId, ended.started);
      if (crossing !== null) {
        this.gate.crossed(context);
        const { code, workspace } = crossing.line;
        events.push(this.notice(code, { agent: agent.displayName, workspace }));
        const crossed = crossingText(crossing, self, text);
        deliveries.push(this.cross(context, crossing, agent.agentId, self, crossed, depth + 1));
        continue;
      }
      if (target.reason === "mention")
        this.routing.owe(context.workspaceId, agent.agentId, self.agentId);
      if (!context.sessions.has(agent.agentId))
        events.push(this.notice("room_joined", { agent: agent.displayName, by: self.displayName }));
      const make = () =>
        this.deliver(
          context,
          agent.agentId,
          depth + 1,
          self,
          envelopeText({
            from: self.displayName,
            role: self.roleName,
            message: text,
            recent: recalled,
            reason: target.reason,
          }),
          target.reason === "progress",
        );
      const admission = this.gate.admit(
        context,
        self.agentId,
        agent.agentId,
        depth + 1,
        target.reason === "progress" ? null : counted,
      );
      if (admission === "send" || admission === "window")
        if (target.reason !== "progress")
          counted = this.gate.reach(context, counted, agent.agentId);
      if (admission === "send") {
        this.gate.sent(context);
        deliveries.push(make());
        continue;
      }
      // Held, never dropped: its mention is recorded and its answer owed now, and it goes out
      // when the window slides or its loop resumes.
      const held = this.gate.hold(context, admission, self, target, ended, counted, make);
      events.push(...held.events);
      deliveries.push(...held.deliveries);
    }
    return { events, deliveries };
  }

  private deliver(
    context: RoomContext,
    agentId: string,
    depth: number,
    from: TeamAgent,
    text: string,
    progress = false,
  ): RoomDelivery {
    const deliveryId = this.newId();
    const mention = this.ledger.mentioned(
      context,
      {
        deliveryId,
        fromAgentId: from.agentId,
        toAgentId: agentId,
        depth: Math.min(depth, EXCHANGE_DEPTH),
      },
      !context.sessions.has(agentId),
    );
    this.routing.made({
      deliveryId,
      depth,
      from: from.displayName,
      digest: deliveryDigest(text),
      ...(mention === undefined ? {} : { mention }),
      ...(progress ? { progress: true as const } : {}),
    });
    return {
      deliveryId,
      workspaceId: context.workspaceId,
      agentId,
      sessionId: this.sessionOf(context, agentId),
      text,
    };
  }

  /**
   * Tells the agent that waits for `self`'s answer that the answering turn was cut off, and
   * settles what `self` owed it: the notice stands in place of the answer, so no later turn of
   * `self` is taken for it. The waiting agent mentions again if it still needs the answer.
   *
   * `sender` is the agent whose delivery started the cut turn. It is told only when `self` owes
   * it an answer: a turn that an answer, or a stopped loop's summary, started has a sender
   * that asked nothing and waits for nothing.
   */
  interrupted(context: RoomContext, sender: string, depth: number): Routed {
    const self = context.team.find((agent) => agent.agentId === context.agentId);
    const agent = context.team.find((item) => item.agentId === sender);
    const waits = this.routing.owedBy(context.workspaceId, context.agentId).includes(sender);
    if (!waits || self === undefined || agent === undefined) return { events: [], deliveries: [] };
    this.routing.settle(context.workspaceId, context.agentId, sender);
    // The line is Lervo's wherever it goes: across to another conversation too, it never reads
    // as the agent's own report.
    const crossing = this.crossings.crossing(context, agent.agentId);
    const text = envelopeText({
      from: self.displayName,
      role: self.roleName,
      message: interruptedMessage(self.displayName),
      recent: [],
      reason: "interrupted",
      ...(crossing === null ? {} : { source: crossing.origin.workspace }),
    });
    const delivery =
      crossing === null
        ? this.deliver(context, agent.agentId, depth + 1, self, text)
        : this.cross(context, crossing, agent.agentId, self, text, depth + 1);
    return { events: [], deliveries: [delivery] };
  }

  /**
   * The owner's own turn for an agent it mentions, which the interface did not give it: the text
   * as the owner wrote it, so the agent reads it as the owner's and owes no one an answer.
   */
  ownerTurn(context: RoomContext, agentId: string, text: string): RoomDelivery {
    const deliveryId = this.newId();
    this.routing.made({ deliveryId, depth: 0, from: OWNER, owner: true });
    return {
      deliveryId,
      workspaceId: context.workspaceId,
      agentId,
      sessionId: this.sessionOf(context, agentId),
      text,
    };
  }

  /** Records a mention's delivered turn, and keeps it open until its end is routed. */
  received(
    sessionId: string,
    deliveryId: string,
    delivery: PendingDelivery,
    mention: RoomMention,
    deliveredAtMs = this.now(),
  ): RoomReceipt {
    const receipt = this.ledger.delivered(sessionId, deliveryId, mention);
    this.routing.delivered({
      mentionId: receipt.mentionId,
      sessionId,
      depth: delivery.depth,
      eventId: receipt.eventId,
      mention,
      deliveredAtMs,
      ...(delivery.digest === undefined ? {} : { digest: delivery.digest }),
      ...(delivery.progress === true ? { progress: true as const } : {}),
    });
    return receipt;
  }

  /**
   * A turn that crosses to another conversation; the session host joins its agent there. It is a
   * mention like any other: recorded in the conversation it goes to, where its delivered turn runs
   * and where the receiver's note of that turn belongs, so its receipt and the claim on its end hold
   * across conversations. Whether its agent joins there is not known here, so the
   * record never says it does.
   */
  private cross(
    context: RoomContext,
    crossing: Crossing,
    agentId: string,
    from: TeamAgent,
    text: string,
    depth: number,
  ): RoomDelivery {
    const deliveryId = this.newId();
    if (crossing.reason === "report")
      this.crossings.reportDelivered(crossing, from.agentId, agentId, deliveryId);
    const there = {
      workspaceId: crossing.workspaceId,
      ...(context.repositoryRoot === undefined ? {} : { repositoryRoot: context.repositoryRoot }),
      ...(context.provider === undefined ? {} : { provider: context.provider }),
    };
    const mention = this.ledger.mentioned(
      there,
      {
        deliveryId,
        fromAgentId: from.agentId,
        toAgentId: agentId,
        depth: Math.min(depth, EXCHANGE_DEPTH),
      },
      false,
    );
    this.routing.made({
      deliveryId,
      depth,
      from: from.displayName,
      origin: crossing.origin,
      digest: deliveryDigest(text),
      ...(mention === undefined ? {} : { mention }),
    });
    return { deliveryId, workspaceId: crossing.workspaceId, agentId, sessionId: null, text };
  }
}
