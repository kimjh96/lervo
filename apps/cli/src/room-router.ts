// Routing between a conversation's agents inside the resident core (Lervo ADE rooms, "Routing").
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import type { ConversationNote } from "./conversation-notes.js";
import { deliveredTurnEvents } from "./room-delivered-turn.js";
import type { RoomContext } from "./room-delivery.js";
import type { RoomEvent } from "./room-events.js";
import { RoomExchange, type Routed } from "./room-exchange.js";
import { type HandOff, handOffOutput, sendHandOffs, startHandOffs } from "./room-handoffs.js";
import { RoomLedger, type RoomMention, type RoomReceipt } from "./room-ledger.js";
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
    this.exchange = new RoomExchange(now, newId, this.ledger, routing, (code, parameters) =>
      this.notice(code, parameters),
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
    this.turns.set(sessionId, {
      depth: delivery?.depth ?? running?.depth ?? 0,
      last: running?.last ?? null,
      streaming: running?.streaming ?? null,
      receipt,
      ...(deliveryId !== undefined && delivery === undefined
        ? { awaiting: { deliveryId, atMs: this.now() } }
        : {}),
    });
    return events.flatMap((event): HostedDecodedEvent[] => {
      if (event.kind !== "item" || event.content.kind !== "user_message") return [event];
      if (deliveryId !== undefined)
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
   * the file has to confirm. The mention closes with the changes its routing made, in one
   * write, so a process that ends before that leaves the claim for another to take over.
   */
  private settle(context: RoomContext, ended: EndedTurn): Routed | Promise<Routed> {
    const { receipt } = ended;
    if (receipt === undefined) return this.exchange.route(context, ended);
    const route = (by: string | null) =>
      this.closing(
        receipt.mentionId,
        by,
        () => this.exchange.route(context, ended),
        // One note per delivered turn, from the last message the agent published in it.
        () => this.ledger.answered(receipt, ended.text),
      );
    const claimed = this.routing.claim(receipt.mentionId);
    return claimed instanceof Promise ? claimed.then(route) : route(claimed);
  }

  /**
   * Routes a turn this process claimed as `by`, and closes its mention with what the routing
   * changed. When the close does not stand, because another process took the claim over, what
   * the routing answered is dropped: its deliveries are not handed out, and `kept` does not run.
   */
  private closing(
    mentionId: string,
    by: string | null,
    route: () => Routed,
    kept?: () => void,
  ): Routed | Promise<Routed> {
    if (by === null) return NOTHING();
    const { routed, closed } = this.routing.close(mentionId, by, route);
    const stand = (stood: boolean) => {
      if (!stood) return NOTHING();
      kept?.();
      return routed;
    };
    return closed instanceof Promise ? closed.then(stand) : stand(closed);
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
    const turn = this.taken(sessionId);
    const routed: Routed & { later: Promise<Routed>[] } = { events: [], deliveries: [], later: [] };
    for (const event of events) {
      routed.events.push(event);
      followTurn(turn, event);
      if (event.kind !== "status" || event.event !== "turn_finished") continue;
      const ended = endTurn(turn);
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
   * first, and whether each is held: by the session's running turn here, which may yet end
   * here, or by the claim of a process that still runs and is routing it.
   */
  open(sessionId?: string): { turn: DeliveredTurn; held: boolean }[] {
    return this.routing.open(sessionId).map((turn) => ({
      turn,
      held:
        this.turns.get(turn.sessionId)?.receipt?.mentionId === turn.mentionId ||
        this.routing.claimed(turn),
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
    const by = await this.routing.claim(turn.mentionId);
    if (text === null) return this.closing(turn.mentionId, by, NOTHING);
    const receipt = receiptOf(turn);
    return this.closing(
      turn.mentionId,
      by,
      () => this.exchange.route(context, { depth: turn.depth, receipt, text }),
      () => this.ledger.answered(receipt, text),
    );
  }

  /**
   * Closes a delivered turn that was cut off, without routing anything it said, and tells the
   * agent that waits for its answer once. The turn is claimed like any other, so two processes
   * tell it once between them.
   */
  async interrupt(context: RoomContext, turn: DeliveredTurn): Promise<Routed> {
    const running = this.turns.get(turn.sessionId);
    if (running?.receipt?.mentionId === turn.mentionId) delete running.receipt;
    if (this.late.get(turn.sessionId)?.receipt?.mentionId === turn.mentionId)
      this.late.delete(turn.sessionId);
    const by = await this.routing.claim(turn.mentionId);
    return this.closing(turn.mentionId, by, () =>
      this.exchange.interrupted(context, turn.mention.fromAgentId, turn.depth),
    );
  }

  private notice(code: string, parameters: Record<string, string | number>): HostedDecodedEvent {
    return {
      kind: "item",
      content: { kind: "lervo_notice", code, parameters },
      createdAtMs: this.now(),
    };
  }
}
