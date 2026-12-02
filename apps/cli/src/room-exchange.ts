// What an ended turn sets off in its conversation (Lervo ADE rooms, "Routing"): a delivery for
// each agent it mentions, the answer back to each agent that asked, or a pause at the exchange
// budget. The router follows the sessions; the exchange decides who a turn reaches.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import { type Crossing, Crossings, crossingText } from "./room-crossing.js";
import type { NoticeOf } from "./room-delivered-turn.js";
import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import {
  deliveryDigest,
  envelopeText,
  interruptedMessage,
  PAUSED_SUMMARY,
  type RoomTurn,
} from "./room-envelope.js";
import type { RoomLedger, RoomMention, RoomReceipt } from "./room-ledger.js";
import { mentionedAgents, turnTargets } from "./room-mentions.js";
import type { PendingDelivery } from "./room-routing-state.js";
import type { RoomRoutingStore } from "./room-routing-store.js";
import type { EndedTurn } from "./room-turn.js";
import type { TeamAgent } from "./workspace-participants.js";

/**
 * ADR-0454's exchange budget, and the depth of a chain from the turn that started it: backstops
 * against agents looping, sized for a team that works in the conversation (ADR-0664). At 12 in 10
 * minutes and a depth of 8, a working room of five paused within minutes of real work.
 */
export const EXCHANGE_LIMIT = 48;
export const EXCHANGE_WINDOW_MS = 10 * 60_000;
export const EXCHANGE_DEPTH = 24;
const RECENT_KEPT = 16;
const OWNER = "Owner";

/** What a turn's end sets off: lines for its conversation, and turns for other agents. */
export interface Routed {
  events: HostedDecodedEvent[];
  deliveries: RoomDelivery[];
}

/** What the process remembers of a conversation; a restart starts its budget's window again. */
interface Room {
  recent: RoomTurn[];
  /** When each agent-to-agent delivery of the current window went out. */
  deliveredAt: number[];
  /** The agent whose turn the owner started, which summarizes a paused exchange. */
  opener: string | null;
  paused: boolean;
}

export class RoomExchange {
  private readonly rooms = new Map<string, Room>();
  private readonly crossings = new Crossings();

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
  ) {}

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
      room = { recent: [], deliveredAt: [], opener: null, paused: false };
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

  /** The owner's turn starts a new exchange in the conversation. */
  ownerSpoke(context: RoomContext, text: string): void {
    const room = this.room(context.workspaceId);
    this.remember(room, { speaker: OWNER, text });
    room.deliveredAt = [];
    room.paused = false;
    room.opener = context.agentId;
  }

  /**
   * Routes a turn that ended with a message. A delivered turn is routed once: its caller has
   * claimed its mention in the routing state, and whoever claims second skips the turn.
   */
  route(context: RoomContext, ended: EndedTurn): Routed {
    const events: HostedDecodedEvent[] = [];
    const deliveries: RoomDelivery[] = [];
    const { text, depth } = ended;
    const self = context.team.find((agent) => agent.agentId === context.agentId);
    if (self === undefined) return { events, deliveries };
    const room = this.room(context.workspaceId);
    const recalled = [...room.recent];
    this.remember(room, { speaker: self.displayName, text });
    const mentioned = mentionedAgents(text, context.team).filter((id) => id !== self.agentId);
    // An agent whose mention waits for this agent's next turn is answered by that turn, unless
    // this turn received a message of its own too; what it owes stays for the next turn either way.
    const unseen = ended.unseen ?? new Set<string>();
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
    if (targets.length === 0) return { events, deliveries };
    const now = this.now();
    room.deliveredAt = room.deliveredAt.filter((at) => now - at < EXCHANGE_WINDOW_MS);
    if (room.paused) return { events, deliveries };
    if (depth + 1 > EXCHANGE_DEPTH || room.deliveredAt.length + targets.length > EXCHANGE_LIMIT) {
      room.paused = true;
      events.push(
        this.notice("room_paused", { turns: room.deliveredAt.length, limit: EXCHANGE_LIMIT }),
      );
      this.ledger.paused(context, {
        agentTurnCount: room.deliveredAt.length,
        limit: EXCHANGE_LIMIT,
        openerAgentId: room.opener,
      });
      const opener = context.team.find((agent) => agent.agentId === room.opener);
      if (opener !== undefined)
        deliveries.push(this.deliver(context, opener.agentId, depth, self, PAUSED_SUMMARY));
      return { events, deliveries };
    }
    for (const target of targets) {
      const agent = context.team.find((item) => item.agentId === target.agentId);
      if (agent === undefined) continue;
      room.deliveredAt.push(now);
      // A report goes up to the agent that started this sub-conversation, and the answer to a
      // report goes back down, never joining a copy of the agent here (ADR-0666).
      const crossing = this.crossings.crossing(context, agent.agentId, ended.started);
      if (crossing !== null) {
        const { code, workspace } = crossing.line;
        events.push(this.notice(code, { agent: agent.displayName, workspace }));
        const crossed = crossingText(crossing, self, text, now);
        deliveries.push(this.cross(context, crossing, agent.agentId, self, crossed, depth + 1));
        continue;
      }
      if (target.reason === "mention")
        this.routing.owe(context.workspaceId, agent.agentId, self.agentId);
      if (!context.sessions.has(agent.agentId))
        events.push(this.notice("room_joined", { agent: agent.displayName, by: self.displayName }));
      deliveries.push(
        this.deliver(
          context,
          agent.agentId,
          depth + 1,
          self,
          envelopeText({
            from: self.displayName,
            role: self.roleName,
            message: text,
            sentAtMs: now,
            recent: recalled,
            reason: target.reason,
          }),
          target.reason === "progress",
        ),
      );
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
   * it an answer: a turn that an answer, or a paused exchange's request, started has a sender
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
