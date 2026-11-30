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
import type { RoomLedger } from "./room-ledger.js";
import { mentionedAgents, turnTargets } from "./room-mentions.js";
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
  ) {}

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
    const owed = new Set(this.routing.owedBy(context.workspaceId, self.agentId));
    const { targets, settled } = turnTargets(mentioned, owed);
    for (const id of settled) this.routing.settle(context.workspaceId, self.agentId, id);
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
      const crossing = this.crossings.crossing(context, agent.agentId);
      if (crossing !== null) {
        const { code, workspace } = crossing.line;
        events.push(this.notice(code, { agent: agent.displayName, workspace }));
        const crossed = crossingText(crossing, self, text);
        deliveries.push(this.cross(crossing, agent.agentId, self, crossed, depth + 1));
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
            recent: recalled,
            reason: target.reason,
          }),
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
    });
    return {
      deliveryId,
      workspaceId: context.workspaceId,
      agentId,
      sessionId: context.sessions.get(agentId) ?? null,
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
        : this.cross(crossing, agent.agentId, self, text, depth + 1);
    return { events: [], deliveries: [delivery] };
  }

  /** A turn that crosses to another conversation; the session host joins its agent there. */
  private cross(
    crossing: Crossing,
    agentId: string,
    from: TeamAgent,
    text: string,
    depth: number,
  ): RoomDelivery {
    const deliveryId = this.newId();
    this.routing.made({ deliveryId, depth, from: from.displayName, origin: crossing.origin });
    return { deliveryId, workspaceId: crossing.workspaceId, agentId, sessionId: null, text };
  }
}
