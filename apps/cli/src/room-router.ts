// Routing between a conversation's agents inside the resident core (Lervo ADE rooms, "Routing").
import type { HostedDecodedEvent } from "@lervo/adapter-contract";

import type { ConversationNote } from "./conversation-notes.js";
import { SessionActivity } from "./room-activity.js";
import { deliveredTurnEvents } from "./room-delivered-turn.js";
import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import { readEnvelope } from "./room-envelope.js";
import type { RoomEvent } from "./room-events.js";
import { RoomExchange, type Routed } from "./room-exchange.js";
import { handOffOutput, offeredDelivery, sendLine, startHandOffs } from "./room-handoffs.js";
import { LateTurns } from "./room-late-turns.js";
import { RoomLedger } from "./room-ledger.js";
import { OwnerTurns } from "./room-owner-turns.js";
import type { DeliveredTurn } from "./room-routing-state.js";
import { RoomRoutingStore } from "./room-routing-store.js";
import { NOTHING, TurnClosing } from "./room-turn-closing.js";
import type { SendLine, SendOffer } from "./room-send-desk.js";
import type { PendingStart } from "./room-starts.js";
import { endTurn, followTurn, resumedTurn, type SessionTurn } from "./room-turn.js";
import type { CheckWaitedAnchors } from "./room-waited-batch.js";
import { WaitedTurns } from "./room-waited-turns.js";

export type { RoomContext, RoomDelivery } from "./room-delivery.js";
export {
  EXCHANGE_DEPTH,
  EXCHANGE_LIMIT,
  EXCHANGE_WINDOW_MS,
  type Routed,
} from "./room-exchange.js";

/**
 * Follows every room session's turns and hands each finished turn to the exchange, which decides
 * what it sets off. It keeps bounded memory of each session. What must outlive the process, the
 * answers owed, the deliveries not sent yet, and the delivered turns still open, lives in the
 * routing store, which never holds message text.
 */
export class RoomRouter {
  private readonly contexts = new Map<string, RoomContext>();
  private readonly turns = new Map<string, SessionTurn>();
  /** Turn ends, and the owner's turns, that wait for their session's conversation to load. */
  private readonly late = new LateTurns();
  private readonly ledger: RoomLedger;
  private readonly exchange: RoomExchange;
  /** Which sessions work now, so a turn reaches the one that does; a captured wake reads it. */
  readonly activity: SessionActivity;
  /** Which agents each owner's turn reached, so one the interface could not check is routed. */
  private readonly ownerTurns: OwnerTurns;
  /** Claims and closes delivered turns, so each is routed once between processes. */
  private readonly closings: TurnClosing;
  /** What a busy session's turn holds back, given to it as one turn when that turn ends. */
  private readonly waited: WaitedTurns;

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
      (workspaceId, agentId, sessions) => this.working(workspaceId, agentId, sessions),
    );
    this.closings = new TurnClosing(routing, this.exchange, this.ledger, this.late, this.turns);
    this.waited = new WaitedTurns(now, newId, routing, this.activity, this.exchange, this.closings);
  }

  /** How a waited batch checks the anchors its messages name (Lervo ADE rooms). */
  checkAnchorsWith(check: CheckWaitedAnchors): void {
    this.waited.checkAnchorsWith(check);
  }

  /**
   * The batches of busy sessions that wrote nothing for the hold limit, as after a turn end this
   * process never saw; they ride the next decoder answer, as recovered deliveries do.
   */
  releaseDue(): Promise<RoomDelivery[]> {
    return this.waited.due();
  }

  /** Lervo's line for each held delivery a process that ended took with it. */
  lostHeld(): RoomDelivery[] {
    return this.waited.lost();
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
    const context = this.contexts.get(sessionId);
    const self = context?.team.find((agent) => agent.agentId === context.agentId);
    if (context === undefined || self === undefined) return NOTHING();
    const made = startHandOffs(self, context.workspaceId, starts, this.newId);
    for (const handOff of made)
      this.routing.made({
        deliveryId: handOff.delivery.deliveryId,
        depth: 0,
        from: self.displayName,
        origin: handOff.origin,
      });
    return handOffOutput(made, (code, parameters) => this.notice(code, parameters));
  }

  /**
   * The deliveries of sent work (ADR-0698), each under the ID it was saved with. Naming its
   * members keeps a delivery whole: a busy session's hold never rewrites it.
   */
  sendOffers(offers: readonly SendOffer[]): RoomDelivery[] {
    return offers.map((offer) => {
      this.routing.made(offeredDelivery(offer));
      const { deliveryId, workspaceId, agentId, sessions, text } = offer;
      const sessionId = this.working(workspaceId, agentId, sessions) ?? sessions.at(-1) ?? null;
      return { deliveryId, workspaceId, agentId, sessionId, text };
    });
  }

  /** The lines a session's conversation shows for what its turn sent. */
  sendLines(sessionId: string, lines: readonly SendLine[]): HostedDecodedEvent[] {
    const made = lines.map((line) => sendLine(line, this.nameOf(sessionId, line.sentBy)));
    return made.map((line) => this.notice(line.code, line.parameters));
  }

  /** Forgets a session whose decoder closed. */
  forget(sessionId: string): void {
    this.contexts.delete(sessionId);
    this.turns.delete(sessionId);
    this.late.forget(sessionId);
    this.activity.forget(sessionId);
  }

  /**
   * Of an agent's `sessions` in a conversation, the one a turn for the agent goes to: the one
   * whose turn runs now; else the one the routing state keeps as the agent's last to work, which
   * outlives this process; else the one whose turn ended last as this process decoded them.
   * Null when none of that is known, and the launch records decide.
   */
  working(workspaceId: string, agentId: string, sessions: readonly string[]): string | null {
    const worked = this.routing.lastWorked(workspaceId, agentId);
    return (
      this.activity.running(sessions) ??
      (worked !== null && sessions.includes(worked) ? worked : null) ??
      this.activity.working(sessions)
    );
  }

  /**
   * A session's process ended. No turn of it runs, and it stays the agent's session that
   * worked last, so the agent's next turn is still sent to it and a join can continue it.
   */
  exited(sessionId: string): void {
    this.activity.stopped(sessionId);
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
    if (context !== undefined) this.routing.worked(context.workspaceId, context.agentId, sessionId);
    const delivery = deliveryId === undefined ? undefined : this.routing.take(deliveryId);
    // The session host holds a delivery until no turn runs, but writes the owner's words at
    // once. A delivered turn the owner speaks into goes on: it keeps its receipt, its depth,
    // and the message it has so far, and its end is routed as its own.
    const earlier = deliveryId === undefined ? this.taken(sessionId) : undefined;
    const running = earlier?.receipt === undefined ? undefined : earlier;
    const { receipt, members, senders } = this.waited.opening(
      sessionId,
      deliveryId,
      delivery,
      earlier,
      running?.receipt,
    );
    const owned = deliveryId === undefined || delivery?.owner === true;
    // The owner's words written into a running turn leave the delivery that started it.
    const started = deliveryId ?? earlier?.delivery;
    this.turns.set(sessionId, {
      depth: delivery?.depth ?? running?.depth ?? 0,
      last: running?.last ?? null,
      streaming: running?.streaming ?? null,
      receipt,
      ...(delivery?.progress === true ? { progress: true as const } : {}),
      ...(started === undefined ? {} : { delivery: started }),
      ...(members === undefined ? {} : { members }),
      ...(senders === undefined ? {} : { senders }),
      // The owner's turns of a session that had not ended its turn stay to be checked.
      ...(owned ? { owner: [...(this.turns.get(sessionId)?.owner ?? [])] } : {}),
      ...(deliveryId !== undefined && delivery === undefined
        ? { awaiting: { deliveryId, atMs: this.now() } }
        : {}),
    });
    return events.flatMap((event): HostedDecodedEvent[] => {
      if (event.kind !== "item" || event.content.kind !== "user_message") return [event];
      // A delivered turn a decoder took for the owner's is another agent's, never checked here.
      // The owner's turn is kept by its session too: whose that is may not be loaded yet.
      if (owned && readEnvelope(event.content.text) === null) {
        this.ownerTurns.wrote(sessionId, event.content.text, context);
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
      turn.receipt = this.exchange.received(
        sessionId,
        deliveryId,
        delivery,
        delivery.mention,
        awaiting.atMs,
      );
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
      // The session that just ended a turn is the agent's session that worked last.
      if (context !== undefined)
        this.routing.worked(context.workspaceId, context.agentId, sessionId);
      const owner = turn.owner ?? [];
      delete turn.owner;
      if (context === undefined) {
        this.late.wait(sessionId, ended, owner);
        continue;
      }
      routed.deliveries.push(...this.unchecked(context, owner, ended?.text ?? null));
      if (ended === null) continue;
      const unseen = this.waited.unseen(sessionId);
      const finished = this.closings.settle(
        context,
        unseen.size === 0 ? ended : { ...ended, unseen },
      );
      if (finished instanceof Promise) routed.later.push(finished);
      else {
        routed.events.push(...finished.events);
        routed.deliveries.push(...finished.deliveries);
      }
    }
    return this.waited.route(sessionId, events, routed);
  }

  /** The owner's turn was given to `agentId` with its join, as the interface routes it. */
  ownerReached(workspaceId: string, text: string, agentId: string): void {
    this.ownerTurns.reach(workspaceId, text, agentId);
  }

  /** The owner's turn was written to a session whose decoder does not route. */
  ownerWrote(sessionId: string, events: readonly HostedDecodedEvent[]): void {
    for (const event of events)
      if (event.kind === "item" && event.content.kind === "user_message")
        if (readEnvelope(event.content.text) === null)
          this.ownerTurns.wrote(sessionId, event.content.text, this.contexts.get(sessionId));
  }

  /** The owner's turn for each agent a lead's turn never reached ({@link OwnerTurns.unreached}). */
  private unchecked(
    context: RoomContext,
    owner: readonly string[],
    said: string | null,
  ): RoomDelivery[] {
    return this.ownerTurns
      .unreached(context, owner, said)
      .map(([agentId, text]) => this.exchange.ownerTurn(context, agentId, text));
  }

  /** Whether a turn of the session ended before its conversation loaded, and still waits. */
  hasLate(sessionId: string): boolean {
    return this.late.has(sessionId);
  }

  /** Routes what waited for the session's conversation, once it is known. */
  routeLate(sessionId: string): Routed | Promise<Routed> {
    const context = this.contexts.get(sessionId);
    const late = context === undefined ? undefined : this.late.take(sessionId);
    if (context === undefined || late === undefined) return NOTHING();
    const owner = this.unchecked(context, late.owner, late.ended?.text ?? null);
    const withOwner = (routed: Routed): Routed => ({
      events: routed.events,
      deliveries: [...owner, ...routed.deliveries],
    });
    if (late.ended === null) return withOwner(NOTHING());
    const settled = this.closings.settle(context, late.ended);
    return settled instanceof Promise ? settled.then(withOwner) : withOwner(settled);
  }

  /** The delivered turns whose end was not routed ({@link TurnClosing.open}). */
  open(sessionId?: string): { turn: DeliveredTurn; held: boolean }[] {
    return this.closings.open(sessionId);
  }

  /** Routes a delivered turn from its transcript's end ({@link TurnClosing.recover}). */
  recover(context: RoomContext, turn: DeliveredTurn, text: string | null): Promise<Routed> {
    return this.closings.recover(context, turn, text);
  }

  /** Closes a delivered turn that was cut off ({@link TurnClosing.interrupt}). */
  interrupt(context: RoomContext, turn: DeliveredTurn): Promise<Routed> {
    return this.closings.interrupt(context, turn);
  }

  /** A Lervo line in a session's conversation, such as the `Stop` gate's (ADR-0696). */
  notice(code: string, parameters: Record<string, string | number>): HostedDecodedEvent {
    return {
      kind: "item",
      content: { kind: "lervo_notice", code, parameters },
      createdAtMs: this.now(),
    };
  }
}
