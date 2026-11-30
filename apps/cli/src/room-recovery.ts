// Recovering delivered turns whose end the room router never routed (Lervo ADE rooms, "Answers
// across a restart"): a resident process that ended, or a turn end that never reached it, leaves
// the turn's receipt open in the routing state. The provider's transcript then says what the turn
// ended with, and the router routes it once.
import type { HostedTranscriptItem } from "@lervo/adapter-contract";

import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import { deliveryDigest, PAUSED_SUMMARY, readEnvelope } from "./room-envelope.js";
import type { RoomRouter } from "./room-router.js";
import type { DeliveredTurn } from "./room-routing-state.js";

/**
 * How far around its delivery's record a delivered turn's own line may be stamped. The session
 * host writes a delivery only while no turn runs, so the provider stamps the line right after
 * the core recorded the delivery, on the same host's clock: the margin before absorbs a clock
 * that stepped, and the bound after a provider that was still starting. A line stamped later is
 * another delivery's, such as when the provider never received this one.
 */
const DELIVERY_MARGIN_MS = 1_000;
const DELIVERY_LATEST_MS = 5 * 60_000;

/** What a transcript says of a delivered turn. */
export interface DeliveredTurnEnd {
  /** The last message the agent published in the turn, or null when it published none. */
  readonly text: string | null;
  /** Whether the transcript shows the turn ended: its closing message, or a later turn. */
  readonly ended: boolean;
}

/**
 * Reads the turn delivered at `deliveredAtMs` out of a session's transcript. The turn's own
 * line is the first line written to the session from then on: a delivered turn or the paused
 * exchange's summary request, stamped right then, and the line with the delivery's `digest`
 * when that is known. When the first line is another, the provider never received this
 * delivery and the answer is null, so one delivery is never read as another.
 *
 * The turn has ended when the provider marks a message as the end of its turn, or when another
 * delivered line follows: the session host writes a delivery only while no turn runs. The
 * owner's own words do not end it, because the session host writes them into a running turn.
 */
export async function deliveredTurnEnd(
  items: AsyncIterable<HostedTranscriptItem>,
  deliveredAtMs: number,
  digest?: string,
): Promise<DeliveredTurnEnd | null> {
  const delivered = (line: string) => readEnvelope(line) !== null || line.trim() === PAUSED_SUMMARY;
  const own = (item: HostedTranscriptItem, line: string): boolean =>
    item.createdAtMs <= deliveredAtMs + DELIVERY_LATEST_MS &&
    delivered(line) &&
    (digest === undefined || deliveryDigest(line) === digest);
  let found = false;
  let asked = false;
  let text: string | null = null;
  for await (const item of items) {
    const content = item.content;
    if (content.kind === "question") asked = found;
    else if (content.kind === "user_message") {
      // The person's answer to the agent's question continues the turn that asked.
      if (asked) asked = false;
      else if (found) {
        if (delivered(content.text)) return { text, ended: true };
      } else if (item.createdAtMs >= deliveredAtMs - DELIVERY_MARGIN_MS) {
        if (!own(item, content.text)) return null;
        found = true;
      }
    } else if (found && content.kind === "agent_message") {
      text = content.text;
      if (item.endsTurn === true) return { text, ended: true };
    }
  }
  return found ? { text, ended: false } : null;
}

export interface RecoveryPorts {
  readonly load: (sessionId: string) => Promise<RoomContext | null>;
  /** What the session's transcript says of the turn; null when it cannot say. */
  readonly readTurn: (turn: DeliveredTurn) => Promise<DeliveredTurnEnd | null>;
  /** Takes the turns a recovered turn's end sets off, for the session host. */
  readonly deliver: (deliveries: readonly RoomDelivery[]) => void;
}

export class RoomRecovery {
  /** Mentions being read, so one turn is never read twice at once. */
  private readonly reading = new Set<string>();

  constructor(
    private readonly router: RoomRouter,
    private readonly ports: RecoveryPorts,
  ) {}

  /**
   * Looks at the delivered turns still open, every session's or one session's, and routes those
   * that ended. A turn this process follows is left alone: its end arrives here. For the others,
   * `over` says the caller knows they ended: the session host wrote the session's next delivery,
   * which it does only while no turn runs, or the session's process ended. Otherwise the
   * transcript must show that the turn is over, not only that the model stopped.
   *
   * It never throws. A turn whose conversation or transcript cannot be read stays open for the
   * next look, except one known to be over whose transcript cannot say what it ended with: that
   * one closes with nothing routed.
   */
  async look(sessionId: string | undefined, over: boolean): Promise<void> {
    for (const { turn, held } of this.router.open(sessionId)) {
      if (held || this.reading.has(turn.mentionId)) continue;
      this.reading.add(turn.mentionId);
      try {
        await this.read(turn, over);
      } catch {
        // The turn stays open; the next look reads it again.
      } finally {
        this.reading.delete(turn.mentionId);
      }
    }
  }

  private async read(turn: DeliveredTurn, over: boolean): Promise<void> {
    const end = await this.ports.readTurn(turn);
    if (end === null ? !over : !end.ended && !over) return;
    const context = await this.ports.load(turn.sessionId);
    if (context === null) return;
    this.ports.deliver((await this.router.recover(context, turn, end?.text ?? null)).deliveries);
  }
}
