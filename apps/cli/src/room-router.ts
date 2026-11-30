// Routing between a conversation's agents inside the resident core (Lervo ADE rooms, "Routing").
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import type { ConversationNote } from "./conversation-notes.js";
import { SessionActivity } from "./room-activity.js";
import { deliveredTurnEvents } from "./room-delivered-turn.js";
import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import { readEnvelope } from "./room-envelope.js";
import type { RoomEvent } from "./room-events.js";
import { RoomExchange, type Routed } from "./room-exchange.js";
import { type HandOff, handOffOutput, sendHandOffs, startHandOffs } from "./room-handoffs.js";
import { RoomLedger, type RoomMention, type RoomReceipt } from "./room-ledger.js";
import { mentionedAgents } from "./room-mentions.js";
import { OwnerTurns } from "./room-owner-turns.js";
import type { DeliveredTurn, PendingDelivery } from "./room-routing-state.js";
import { RoomRoutingStore } from "./room-routing-store.js";
import type { PendingSend } from "./room-sends.js";
import type { PendingStart } from "./room-starts.js";
import {
  endTurn,
  type EndedTurn,
  followTurn,
  receiptOf,
  resumedTurn,
  type SessionTurn,
} from "./room-turn.js";
import type { TeamAgent } from "./workspace-participants.js";

export type { RoomContext, RoomDelivery } from "./room-delivery.js";
export {
  EXCHANGE_DEPTH,
  EXCHANGE_LIMIT,
  EXCHANGE_WINDOW_MS,
  type Routed,
} from "./room-exchange.js";

const NOTHING = (): Routed => ({ events: [], deliveries: [] });

/**
 * Follows every room session's turns and hands each finished turn to the exchange, which decides
 * what it sets off. It keeps bounded memory of each session. What must outlive the process, the
 * answers owed, the deliveries not sent yet, and the delivered turns still open, lives in the
 * routing store, which never holds message text.
 */
export class RoomRouter {
  private readonly contexts = new Map<string, RoomContext>();
  private readonly turns = new Map<string, SessionTurn>();
  /** Turn ends that wait for their session's conversation to load, the newest per session. */
  private readonly late = new Map<string, EndedTurn>();
  private readonly ledger: RoomLedger;
  private readonly exchange: RoomExchange;
  /** Which sessions work now, so a turn reaches the one of an agent's several that does. */
  private readonly activity: SessionActivity;
  /** Which agents each owner's turn reached, so one the interface could not check is routed. */
  private readonly ownerTurns: OwnerTurns;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly newId: () => string = () => crypto.randomUUID(),
    /** Keeps the room's records; nothing reads them back here, and a failure is the caller's. */
    record: (repositoryRoot: string, events: RoomEvent[]) => void = () => undefined,
    /** Writes an agent's note after a turn a mention delivered (ADR-0648). */
    note: (note: ConversationNote) => void = () => undefined,
    /** Keeps what routing must not lose when the process ends; in memory alone by default. */
    private readonly routing: RoomRoutingStore = new RoomRoutingStore(now),
  ) {
    this.ledger = new RoomLedger(now, record, note);
    this.activity = new SessionActivity(now);
    this.ownerTurns = new OwnerTurns(now);
    this.exchange = new RoomExchange(
      now,
      newId,
      this.ledger,
      routing,
      (code, parameters) => this.notice(code, parameters),
      (sessions) => this.activity.working(sessions),
    );
  }

  /** Records what the core loaded about a session's conversation. */
  know(sessionId: string, context: RoomContext): void {
    this.contexts.set(sessionId, context);
  }

  /** The conversation a session takes part in, as its room knows it. */
  conversationOf(sessionId: string): string | null {
    return this.contexts.get(sessionId)?.workspaceId ?? null;
  }

  /** The agent of a session whose conversation the core loaded, or null. */
  agentOf(sessionId: string): string | null {
    return this.contexts.get(sessionId)?.agentId ?? null;
  }

  /** The display name of an agent of the session's team, or null when the team lacks it. */
  nameOf(sessionId: string, agentId: string): string | null {
    const team = this.contexts.get(sessionId)?.team ?? [];
    return team.find((agent) => agent.agentId === agentId)?.displayName ?? null;
  }

  /**
   * The deliveries that open the conversations a session's agent started, when its turn ends
   * (Lervo ADE rooms, "How an agent starts a conversation"), and the line each adds here.
   */
  starts(sessionId: string, starts: readonly PendingStart[]): Routed {
    return this.handOut(sessionId, (self, workspaceId) =>
      startHandOffs(self, workspaceId, starts, this.newId),
    );
  }

  /** The deliveries of the work a session's agent sent to teammates' conversations (ADR-0657). */
  sends(sessionId: string, sends: readonly PendingSend[]): Routed {
    return this.handOut(sessionId, (self, workspaceId) =>
      sendHandOffs(self, workspaceId, sends, this.newId),
    );
  }

  private handOut(
    sessionId: string,
    handOffs: (self: TeamAgent, workspaceId: string) => HandOff[],
  ): Routed {
    const context = this.contexts.get(sessionId);
    const self = context?.team.find((agent) => agent.agentId === context.agentId);
    if (context === undefined || self === undefined) return NOTHING();
    const made = handOffs(self, context.workspaceId);
    for (const handOff of made)
      this.routing.made({
        deliveryId: handOff.delivery.deliveryId,
        depth: 0,
        from: self.displayName,
        origin: handOff.origin,
      });
    return handOffOutput(made, (code, parameters) => this.notice(code, parameters));
  }

  /** Forgets a session whose decoder closed. */
  forget(sessionId: string): void {
    this.contexts.delete(sessionId);
    this.turns.delete(sessionId);
    this.late.delete(sessionId);
    this.activity.forget(sessionId);
  }

  /** Of `sessions`, the one that works now as this process decoded them, or null. */
  working(sessions: readonly string[]): string | null {
    return this.activity.working(sessions);
  }

  /** A session's process ended: it no longer works, whatever its last turn did. */
  exited(sessionId: string): void {
    this.activity.forget(sessionId);
  }

  /**
   * What `send` showed for a turn the session host wrote: the owner's own text, or a delivery,
   * which shows as the sender's message. The owner's turn starts a new exchange.
   */
  sent(
    sessionId: string,
    deliveryId: string | undefined,
    events: readonly HostedDecodedEvent[],
  ): HostedDecodedEvent[] {
    const context = this.contexts.get(sessionId);
    this.activity.began(sessionId);
    const delivery = deliveryId === undefined ? undefined : this.routing.take(deliveryId);
    // The session host holds a delivery until no turn runs, but writes the owner's words at
    // once. A delivered turn the owner speaks into goes on: it keeps its receipt, its depth,
    // and the message it has so far, and its end is routed as its own.
    const earlier = deliveryId === undefined ? this.taken(sessionId) : undefined;
    const running = earlier?.receipt === undefined ? undefined : earlier;
    const receipt =
      deliveryId !== undefined && delivery?.mention !== undefined
        ? this.receive(sessionId, deliveryId, delivery, delivery.mention)
        : running?.receipt;
    const owned = deliveryId === undefined || delivery?.owner === true;
    this.turns.set(sessionId, {
      depth: delivery?.depth ?? running?.depth ?? 0,
      last: running?.last ?? null,
      streaming: running?.streaming ?? null,
      receipt,
      // The owner's turns of a session that had not ended its turn stay to be checked.
      ...(owned ? { owner: [...(this.turns.get(sessionId)?.owner ?? [])] } : {}),
      ...(deliveryId !== undefined && delivery === undefined
        ? { awaiting: { deliveryId, atMs: this.now() } }
        : {}),
    });
    return events.flatMap((event): HostedDecodedEvent[] => {
      if (event.kind !== "item" || event.content.kind !== "user_message") return [event];
      // A delivered turn a decoder took for the owner's is another agent's, never checked here.
      if (owned && context !== undefined && readEnvelope(event.content.text) === null) {
        this.ownerTurns.reach(context.workspaceId, event.content.text, context.agentId);
        this.turns.get(sessionId)?.owner?.push(event.content.text);
      }
      if (deliveryId !== undefined && !owned)
        return deliveredTurnEvents(
          event,
          event.content.text,
          delivery?.origin,
          (code, parameters) => this.notice(code, parameters),
        );
      if (context !== undefined) this.exchange.ownerSpoke(context, event.content.text);
      return [event];
    });
  }

  /**
   * The session's turn as this process follows it. A process that did not see the turn start
   * takes up the delivered turn still open for the session, so its end is routed as its own.
   */
  private taken(sessionId: string): SessionTurn {
    const known = this.turns.get(sessionId);
    if (known !== undefined) return known;
    const turn = resumedTurn(this.routing.open(sessionId).at(-1));
    this.turns.set(sessionId, turn);
    return turn;
  }

  /** Records a mention's delivered turn, and keeps it open until its end is routed. */
  private receive(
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
    });
    return receipt;
  }

  /** The delivery a session's turn carried that this process did not know, or null. */
  awaiting(sessionId: string): string | null {
    return this.turns.get(sessionId)?.awaiting?.deliveryId ?? null;
  }

  /**
   * Takes up a delivery another resident process made, once the routing state was read again:
   * the turn it carried gains its depth and its receipt, while that turn still runs.
   */
  adopt(sessionId: string, deliveryId: string): void {
    const turn = this.turns.get(sessionId);
    const awaiting = turn?.awaiting;
    if (turn === undefined || awaiting?.deliveryId !== deliveryId) return;
    delete turn.awaiting;
    const delivery = this.routing.take(deliveryId);
    if (delivery === undefined) return;
    turn.depth = delivery.depth;
    if (delivery.mention !== undefined)
      turn.receipt = this.receive(sessionId, deliveryId, delivery, delivery.mention, awaiting.atMs);
  }

  /**
   * Routes an ended turn. A delivered turn is claimed first, in the routing state and under its
   * file's lock, so that this process's live path, its recovery, and another resident process
   * route it once between them: whoever claims second skips it. The answer waits for a claim
   * the file has to confirm.
   */
  private settle(context: RoomContext, ended: EndedTurn): Routed | Promise<Routed> {
    const route = (claimed: boolean) => (claimed ? this.exchange.route(context, ended) : NOTHING());
    if (ended.receipt === undefined) return route(true);
    const claimed = this.routing.claim(ended.receipt.mentionId);
    return typeof claimed === "boolean" ? route(claimed) : claimed.then(route);
  }

  /**
   * Follows a session's decoded output, and answers what its finished turn sets off. `later`
   * holds what a delivered turn's end sets off once its claim is confirmed. A turn that ends
   * before the session's conversation loaded waits for it; {@link routeLate} routes it.
   */
  observe(
    sessionId: string,
    events: readonly HostedDecodedEvent[],
  ): Routed & { later: Promise<Routed>[] } {
    const context = this.contexts.get(sessionId);
    this.activity.decoded(sessionId, events);
    const turn = this.taken(sessionId);
    const routed: Routed & { later: Promise<Routed>[] } = { events: [], deliveries: [], later: [] };
    for (const event of events) {
      routed.events.push(event);
      followTurn(turn, event);
      if (event.kind !== "status" || event.event !== "turn_finished") continue;
      const ended = endTurn(turn);
      const owner = turn.owner ?? [];
      delete turn.owner;
      if (context !== undefined)
        routed.deliveries.push(...this.unchecked(context, owner, ended?.text ?? null));
      if (ended === null) continue;
      if (context === undefined) {
        this.late.set(sessionId, ended);
        continue;
      }
      const finished = this.settle(context, ended);
      if (finished instanceof Promise) routed.later.push(finished);
      else {
        routed.events.push(...finished.events);
        routed.deliveries.push(...finished.deliveries);
      }
    }
    return routed;
  }

  /** The owner's turn was given to `agentId` with its join, as the interface routes it. */
  ownerReached(workspaceId: string, text: string, agentId: string): void {
    this.ownerTurns.reach(workspaceId, text, agentId);
  }

  /**
   * The owner's turns the lead received whose mentions the interface did not route, as its turn
   * ends: each mentioned agent the turn never reached receives it now, once. An agent the lead's
   * own turn mentions hears of it from the lead, with the owner's turn recalled.
   */
  private unchecked(
    context: RoomContext,
    owner: readonly string[],
    said: string | null,
  ): RoomDelivery[] {
    if (context.leadAgentId !== context.agentId) return [];
    const { workspaceId, team } = context;
    const asked = said === null ? [] : mentionedAgents(said, team);
    const deliveries: RoomDelivery[] = [];
    for (const text of owner)
      for (const agentId of mentionedAgents(text, team)) {
        if (agentId === context.agentId || asked.includes(agentId)) continue;
        if (this.ownerTurns.reachedAgent(workspaceId, text, agentId)) continue;
        this.ownerTurns.reach(workspaceId, text, agentId);
        deliveries.push(this.exchange.ownerTurn(context, agentId, text));
      }
    return deliveries;
  }

  /** Whether a turn of the session ended before its conversation loaded, and still waits. */
  hasLate(sessionId: string): boolean {
    return this.late.has(sessionId);
  }

  /** Routes the turn end that waited for the session's conversation, once it is known. */
  routeLate(sessionId: string): Routed | Promise<Routed> {
    const context = this.contexts.get(sessionId);
    const ended = this.late.get(sessionId);
    if (context === undefined || ended === undefined) return NOTHING();
    this.late.delete(sessionId);
    return this.settle(context, ended);
  }

  /**
   * The delivered turns whose end was not routed, every session's or one session's, oldest
   * first, and whether the session's running turn still holds each: one it holds may yet end here.
   */
  open(sessionId?: string): { turn: DeliveredTurn; held: boolean }[] {
    return this.routing.open(sessionId).map((turn) => ({
      turn,
      held: this.turns.get(turn.sessionId)?.receipt?.mentionId === turn.mentionId,
    }));
  }

  /**
   * Routes a delivered turn whose end the router never saw, from the message its transcript says
   * it ended with, or closes it when it ended with none. The turn is claimed like one that ends
   * here, so it is routed once however often this is asked, whether or not its own end arrives
   * later, and whichever process asks.
   */
  async recover(context: RoomContext, turn: DeliveredTurn, text: string | null): Promise<Routed> {
    const running = this.turns.get(turn.sessionId);
    if (running?.receipt?.mentionId === turn.mentionId) delete running.receipt;
    // A turn end that waited for the conversation is this same turn's: the transcript speaks for it.
    if (this.late.get(turn.sessionId)?.receipt?.mentionId === turn.mentionId)
      this.late.delete(turn.sessionId);
    const claimed = await this.routing.claim(turn.mentionId);
    if (!claimed || text === null) return NOTHING();
    return this.exchange.route(context, { depth: turn.depth, receipt: receiptOf(turn), text });
  }

  private notice(code: string, parameters: Record<string, string | number>): HostedDecodedEvent {
    return {
      kind: "item",
      content: { kind: "lervo_notice", code, parameters },
      createdAtMs: this.now(),
    };
  }
}
