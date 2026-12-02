// Reading a delivered turn back from its session's own transcript (Lervo ADE rooms, "Answers
// across a restart"), once the process that followed the turn ended.
import { type DeliveredTurnEnd, deliveredTurnEnd } from "./room-recovery.js";
import type { DeliveredTurn } from "./room-routing-state.js";
import { sessionTranscript } from "./room-session-transcript.js";

/** What the transcript of the turn's session says of it, or null when it cannot say. */
export async function readDeliveredTurn(turn: DeliveredTurn): Promise<DeliveredTurnEnd | null> {
  const items = await sessionTranscript(turn.sessionId);
  return items === null ? null : deliveredTurnEnd(items, turn.deliveredAtMs, turn.digest);
}
