// Recovering delivered turns whose end the room router never routed (Lervo ADE rooms, "Answers
// across a restart"): a resident process that ended, or a turn end that never reached it, leaves
// the turn's receipt open in the routing state. The provider's transcript then says what the turn
// ended with, and the router routes it once.
import type { HostedTranscriptItem } from "@lervo/adapter-contract";

import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import { deliveryDigest, isDeliveredTurn } from "./room-envelope.js";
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
  /** When the agent published that message; absent when it published none. */
  readonly endedAtMs?: number;
  /** Whether the transcript shows the turn ended: its closing message, or a later delivery. */
  readonly ended: boolean;
  /**
   * The turn was cut off: another delivery follows it, yet it carries no end mark in a
   * transcript that marks other turns' ends. Its last message is one from its middle.
   */
  readonly cut?: true;
}

/**
 * How the caller knows that a delivered turn it does not follow is over, if it does:
 * - `finished`: this process decoded the turn's end, without the message before it;
 * - `delivery`: the session host wrote the session's next delivery, which it does only while no
 *   turn runs;
 * - `exit`: the session host reported that the session's process ended.
 */
export type TurnOver = "finished" | "delivery" | "exit";

/**
 * Reads the turn delivered at `deliveredAtMs` out of a session's transcript. The turn's own
 * line is the first line written to the session from then on: a delivered turn or the legacy paused
 * exchange's summary request, stamped right then, and the line with the delivery's `digest`
 * when that is known. When the first line is another, the provider never received this
 * delivery and the answer is null, so one delivery is never read as another.
 *
 * The turn has ended when the provider marks a message as the end of its turn, or when another
 * delivered line follows: the session host writes a delivery only while no turn runs. The
 * owner's own words do not end it, because the session host writes them into a running turn.
 * A turn that another delivery follows without a mark of its own was cut off, when the
 * transcript marks the ends of other turns: its process ended in the middle of it.
 */
export async function deliveredTurnEnd(
  items: AsyncIterable<HostedTranscriptItem>,
  deliveredAtMs: number,
  digest?: string,
): Promise<DeliveredTurnEnd | null> {
  const delivered = isDeliveredTurn;
  const own = (item: HostedTranscriptItem, line: string): boolean =>
    item.createdAtMs <= deliveredAtMs + DELIVERY_LATEST_MS &&
    delivered(line) &&
    (digest === undefined || deliveryDigest(line) === digest);
  let found = false;
  let asked = false;
  let marks = false;
  let text: string | null = null;
  let endedAtMs: number | undefined;
  const said = () => ({ text, ...(endedAtMs === undefined ? {} : { endedAtMs }) });
  // One reader for the whole scan, so reading on after the turn does not start it over.
  const reader = items[Symbol.asyncIterator]();
  const rest: AsyncIterable<HostedTranscriptItem> = { [Symbol.asyncIterator]: () => reader };
  for await (const item of rest) {
    const content = item.content;
    if (!found && item.endsTurn === true) marks = true;
    if (content.kind === "question") asked = found;
    else if (content.kind === "user_message") {
      // The person's answer to the agent's question continues the turn that asked.
      if (asked) asked = false;
      else if (found) {
        if (!delivered(content.text)) continue;
        // The turn was cut off when the transcript marks turns' ends, before it or after it:
        // a session that joined with this delivery has no turn before it.
        if (!marks) for await (const later of rest) marks ||= later.endsTurn === true;
        return { ...said(), ended: true, ...(marks ? { cut: true } : {}) };
      } else if (item.createdAtMs >= deliveredAtMs - DELIVERY_MARGIN_MS) {
        if (!own(item, content.text)) return null;
        found = true;
      }
    } else if (found && content.kind === "agent_message") {
      text = content.text;
      endedAtMs = item.createdAtMs;
      if (item.endsTurn === true) return { ...said(), ended: true };
    }
  }
  return found ? { ...said(), ended: false } : null;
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
   * Looks at the delivered turns still open, every session's or one session's, and settles those
   * that are over. A turn this process follows, or one a running process claimed, is left
   * alone. For the others, `over` says how the caller knows they are over, if it does;
   * otherwise the transcript must show that the turn is over, not only that the model stopped.
   *
   * A turn the transcript shows ended is routed from its last message. A turn that was cut
   * off is never routed, whatever tells the core it is over: a message from the middle of a
   * turn is not the agent's answer. It closes as interrupted, and the agent that waits is told
   * once. That is a turn the transcript shows cut, and one whose session's process ended
   * without the transcript showing its end.
   *
   * It never throws. A turn whose conversation or transcript cannot be read stays open for the
   * next look.
   */
  async look(sessionId: string | undefined, over: TurnOver | null): Promise<void> {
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

  private async read(turn: DeliveredTurn, over: TurnOver | null): Promise<void> {
    const end = await this.ports.readTurn(turn);
    // A transcript without the turn's own line says nothing of it: the provider never received
    // the delivery, or keeps no transcript. A turn known to be over then closes unrouted.
    const settle =
      end === null
        ? over === null
          ? null
          : ("close" as const)
        : end.ended && end.cut !== true
          ? ("route" as const)
          : end.cut === true || over === "exit"
            ? ("interrupt" as const)
            : over === "finished"
              ? ("route" as const)
              : null;
    if (settle === null) return;
    const context = await this.ports.load(turn.sessionId);
    if (context === null) return;
    const routed =
      settle === "interrupt"
        ? await this.router.interrupt(context, turn)
        : await this.router.recover(
            context,
            turn,
            settle === "route" ? (end?.text ?? null) : null,
            end?.endedAtMs,
          );
    this.ports.deliver(routed.deliveries);
  }
}
