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
 * Reads the turn delivered at `deliveredAtMs` out of a session's transcript: the delivered turn
 * stamped right then, up to the message its provider marks as the turn's end or to the next
 * turn. The turn's own line is a delivered turn's or the paused exchange's summary request,
 * and, when the delivery's `digest` is known, the line with that digest. Null when the
 * transcript holds no such line, so one delivery is never read as another.
 */
export async function deliveredTurnEnd(
  items: AsyncIterable<HostedTranscriptItem>,
  deliveredAtMs: number,
  digest?: string,
): Promise<DeliveredTurnEnd | null> {
  const own = (item: HostedTranscriptItem, line: string): boolean =>
    item.createdAtMs >= deliveredAtMs - DELIVERY_MARGIN_MS &&
    item.createdAtMs <= deliveredAtMs + DELIVERY_LATEST_MS &&
    (readEnvelope(line) !== null || line.trim() === PAUSED_SUMMARY) &&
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
      else if (found) return { text, ended: true };
      else found = own(item, content.text);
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
  /** This resident process, as a delivered turn names the process that follows it. */
  readonly holder: string;
  /** Whether the resident process a turn names still runs. */
  readonly alive: (holder: string) => boolean;
}

/** Whether the process of a holder `<pid>:<instance>` still runs, as the system says. */
export function residentAlive(holder: string): boolean {
  const pid = Number.parseInt(holder, 10);
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // A process of another user exists too; only a missing one is gone.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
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
   * `over` says the caller knows they ended, as when the session host wrote the session's next
   * delivery, which it does only while no turn runs. Otherwise the transcript's own mark of the
   * end must show it, and a turn that another resident process still follows is left to that
   * process: during a CLI upgrade the old process sees the end a moment after the transcript
   * shows it, and both would route it.
   *
   * It never throws. A turn whose conversation or transcript cannot be read stays open for the
   * next look, except one known to be over whose transcript cannot say what it ended with: that
   * one closes with nothing routed.
   */
  async look(sessionId: string | undefined, over: boolean): Promise<void> {
    for (const { turn, held } of this.router.open(sessionId)) {
      if (held || this.reading.has(turn.mentionId)) continue;
      if (!over && this.followedElsewhere(turn)) continue;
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

  private followedElsewhere(turn: DeliveredTurn): boolean {
    const { holder } = turn;
    return holder !== undefined && holder !== this.ports.holder && this.ports.alive(holder);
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
