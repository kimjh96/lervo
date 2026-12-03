// The waits of workers on their own pull requests' checks, as the work room keeps them (pli_7a000996):
// a deadline that passed ends its wait and rule 2 applies, and the watch's end ends a wait whose
// worker is already in a later turn. The records decide; this only finds the times and writes.
import {
  heldWait,
  nextWaitEnd,
  waitsRunOut,
  watchEndedInTurn,
  type WorkAgent,
  type WorkLedger,
} from "@lervo/repository-knowledge";

import type { WorkRoomPorts } from "./work-room-deliveries.js";

type WaitPorts = Pick<WorkRoomPorts, "ledger" | "move" | "now">;

/**
 * Ends every wait of a repository whose deadline passed, and answers the records after it. A write
 * that fails leaves the wait held and shown, and the next look at the records tries it again.
 */
export async function endWaitsRunOut(
  ports: WaitPorts,
  root: string,
  ledger: WorkLedger,
): Promise<WorkLedger> {
  const next = nextWaitEnd(ledger);
  if (next === null) return ledger;
  const now = ports.now();
  if (Date.parse(now) < Date.parse(next)) return ledger;
  const moved = await ports.move(root, (latest) => waitsRunOut(latest, now)).catch(() => null);
  return moved?.ok === true ? ports.ledger(root) : ledger;
}

/** The watch ended while a later turn of the agent runs: its waits end, and that turn is judged. */
export async function endWatchedWaits(
  ports: WaitPorts,
  root: string,
  agent: WorkAgent,
): Promise<void> {
  const ledger = await ports.ledger(root);
  const held = [...ledger.waits.keys()].some((itemId) => heldWait(ledger, itemId) !== null);
  if (held) await ports.move(root, (latest) => watchEndedInTurn(latest, agent));
}
