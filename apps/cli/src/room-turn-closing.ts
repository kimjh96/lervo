// Routes each delivered turn once between a resident process's live path, its recovery, and any
// other resident process (Lervo ADE rooms, "Routing"): a turn is claimed in the routing state
// first, and its mention closes with what its routing changed, in one write.
import type { RoomContext } from "./room-delivery.js";
import type { RoomExchange, Routed } from "./room-exchange.js";
import type { LateTurns } from "./room-late-turns.js";
import type { RoomLedger } from "./room-ledger.js";
import type { DeliveredTurn } from "./room-routing-state.js";
import type { RoomRoutingStore } from "./room-routing-store.js";
import { type EndedTurn, receiptOf, type SessionTurn } from "./room-turn.js";

export const NOTHING = (): Routed => ({ events: [], deliveries: [] });

/** Claims and closes delivered turns for a {@link RoomRouter}, over its sessions' turns. */
export class TurnClosing {
  constructor(
    private readonly routing: RoomRoutingStore,
    private readonly exchange: RoomExchange,
    private readonly ledger: RoomLedger,
    private readonly late: LateTurns,
    private readonly turns: ReadonlyMap<string, SessionTurn>,
  ) {}

  /**
   * Routes an ended turn. A delivered turn is claimed first, in the routing state and under its
   * file's lock, so that this process's live path, its recovery, and another resident process
   * route it once between them: whoever claims second skips it. The answer waits for a claim
   * the file has to confirm. The mention closes with the changes its routing made, in one
   * write, so a process that ends before that leaves the claim for another to take over.
   */
  settle(context: RoomContext, ended: EndedTurn): Routed | Promise<Routed> {
    // Loop detection reads the evidence of progress first, when this turn may end a streak.
    const ready = this.exchange.prepare(context, ended);
    return ready === null
      ? this.settleNow(context, ended)
      : ready.then(() => this.settleNow(context, ended));
  }

  private settleNow(context: RoomContext, ended: EndedTurn): Routed | Promise<Routed> {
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
  async recover(
    context: RoomContext,
    turn: DeliveredTurn,
    text: string | null,
    endedAtMs?: number,
  ): Promise<Routed> {
    const by = await this.takeUp(turn);
    if (text === null) return this.closing(turn.mentionId, by, NOTHING);
    const receipt = receiptOf(turn);
    const progress = turn.progress === true ? { progress: true as const } : {};
    await this.exchange.prepare(context, { depth: turn.depth, receipt, text });
    return this.closing(
      turn.mentionId,
      by,
      () =>
        this.exchange.route(context, {
          depth: turn.depth,
          receipt,
          text,
          sessionId: turn.sessionId,
          ...(endedAtMs === undefined ? {} : { endedAtMs }),
          ...progress,
        }),
      () => this.ledger.answered(receipt, text),
    );
  }

  /**
   * Closes a delivered turn that was cut off, without routing anything it said, and tells the
   * agent that waits for its answer once. The turn is claimed like any other, so two processes
   * tell it once between them.
   */
  async interrupt(context: RoomContext, turn: DeliveredTurn): Promise<Routed> {
    const by = await this.takeUp(turn);
    return this.closing(turn.mentionId, by, () =>
      this.exchange.interrupted(context, turn.mention.fromAgentId, turn.depth),
    );
  }

  /**
   * Closes a mention whose delivered turn another mention's routing answers, as for the older
   * messages of a waited batch: claimed like any turn, so it closes once between processes.
   */
  async closeQuietly(mentionId: string): Promise<void> {
    const by = await Promise.resolve(this.routing.claim(mentionId));
    await this.closing(mentionId, by, NOTHING);
  }

  /**
   * Claims a turn its transcript settles. The session's running turn here no longer routes it,
   * and a turn end that waited for the conversation is this same turn's: the transcript speaks
   * for it.
   */
  private takeUp(turn: DeliveredTurn): Promise<string | null> {
    const running = this.turns.get(turn.sessionId);
    if (running?.receipt?.mentionId === turn.mentionId) delete running.receipt;
    this.late.recovered(turn.sessionId, turn.mentionId);
    return Promise.resolve(this.routing.claim(turn.mentionId));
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
}
