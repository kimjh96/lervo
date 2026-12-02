// What sent work asks of a room (ADR-0698): where a delivery goes, whether its recipient or its
// sender works now, and the lines a sender's conversation shows.
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import type { SessionActivity } from "./room-activity.js";
import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import { offeredDelivery, sendLine } from "./room-handoffs.js";
import type { RoomRoutingStore } from "./room-routing-store.js";
import type { RoomTurns, SendLine } from "./room-send-desk.js";
import type { SendOffer } from "./room-send-offers.js";
import { HOLD_LIMIT_MS } from "./room-waited-turns.js";

/** What the room's router answers about its sessions. */
export interface RoomSessions {
  conversationOf(sessionId: string): string | null;
  nameOf(sessionId: string, agentId: string): string | null;
  working(workspaceId: string, agentId: string, sessions: readonly string[]): string | null;
  notice(code: string, parameters: Record<string, string | number>): HostedDecodedEvent;
}

export class SendRouting implements RoomTurns {
  constructor(
    private readonly contexts: ReadonlyMap<string, RoomContext>,
    private readonly activity: SessionActivity,
    private readonly routing: RoomRoutingStore,
    private readonly sessions: RoomSessions,
  ) {}

  conversationOf(sessionId: string): string | null {
    return this.sessions.conversationOf(sessionId);
  }

  /**
   * The deliveries of `offers`, each under the ID it was saved with. Naming its members keeps a
   * delivery whole: a busy session's hold never rewrites it.
   */
  deliveries(offers: readonly SendOffer[]): RoomDelivery[] {
    return offers.map((offer) => {
      this.routing.made(offeredDelivery(offer));
      const { deliveryId, workspaceId, agentId, sessions, text } = offer;
      const working = this.sessions.working(workspaceId, agentId, sessions);
      return {
        deliveryId,
        workspaceId,
        agentId,
        sessionId: working ?? sessions.at(-1) ?? null,
        text,
      };
    });
  }

  /** The lines a session's conversation shows for what its turn sent. */
  lines(sessionId: string, lines: readonly SendLine[]): HostedDecodedEvent[] {
    return lines.map((line) => {
      const made = sendLine(line, this.sessions.nameOf(sessionId, line.sentBy));
      return this.sessions.notice(made.code, made.parameters);
    });
  }

  /** Whether a turn of any of these sessions runs, and wrote something lately (#885). */
  busy(sessions: readonly string[]): boolean {
    return sessions.some((sessionId) => this.activity.runsWithin(sessionId, HOLD_LIMIT_MS));
  }

  running(agentId: string, workspaceId: string | undefined): boolean {
    const here = [...this.contexts].filter(
      ([, context]) =>
        context.agentId === agentId &&
        (workspaceId === undefined || context.workspaceId === workspaceId),
    );
    return this.busy(here.map(([sessionId]) => sessionId));
  }
}
