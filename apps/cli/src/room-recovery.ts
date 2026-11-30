// Recovering delivered turns whose end the room router never routed (Lervo ADE rooms, "Answers
// across a restart"): a resident process that ended, or a turn end that never reached it, leaves
// the turn's receipt open in the routing state. The provider's transcript then says what the turn
// ended with, and the router routes it once.
import type { HostedTranscriptItem } from "@lervo/adapter-contract";

import type { RoomContext, RoomDelivery } from "./room-delivery.js";
import { readEnvelope } from "./room-envelope.js";
import type { RoomRouter } from "./room-router.js";
import type { DeliveredTurn } from "./room-routing-state.js";

/**
 * How far before its delivery's record a delivered turn's own line may be stamped. The provider
 * stamps the line after the core recorded the delivery, on the same host's clock, so the margin
 * only absorbs a clock that stepped. It stays far below a turn's length, so the turn delivered
 * before this one is never taken for it.
 */
const DELIVERY_MARGIN_MS = 1_000;

/** What a transcript says of a delivered turn. */
export interface DeliveredTurnEnd {
  /** The last message the agent published in the turn, or null when it published none. */
  readonly text: string | null;
  /** Whether the transcript shows the turn ended: its closing message, or a later turn. */
  readonly ended: boolean;
}

/**
 * Reads the turn delivered at `deliveredAtMs` out of a session's transcript: the first delivered
 * turn stamped from then on, up to the message its provider marks as the turn's end or to the
 * next turn. Null when the transcript holds no such turn.
 */
export async function deliveredTurnEnd(
  items: AsyncIterable<HostedTranscriptItem>,
  deliveredAtMs: number,
): Promise<DeliveredTurnEnd | null> {
  let found = false;
  let asked = false;
  let text: string | null = null;
  for await (const item of items) {
    const content = item.content;
    if (content.kind === "question") asked = found;
    else if (content.kind === "user_message") {
      // The person's answer to the agent's question continues the turn that asked.
      if (asked) asked = false;
      else if (found) return { text, ended: true };
      else
        found =
          item.createdAtMs >= deliveredAtMs - DELIVERY_MARGIN_MS &&
          readEnvelope(content.text) !== null;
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
  /** Reads the routing state again, so a turn another process routed meanwhile is known. */
  readonly sync: () => Promise<void>;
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
   * `over` says the caller knows they ended, as when the session's next turn began; otherwise
   * only the transcript's own mark of the end counts, because the turn may still run.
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
    // Reading took a while: the process that held the turn may have routed its end since.
    await this.ports.sync();
    this.ports.deliver(this.router.recover(context, turn, end?.text ?? null).deliveries);
  }
}
