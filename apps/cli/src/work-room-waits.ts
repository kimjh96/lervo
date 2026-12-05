// The waits of turns that ended while what they started still runs, as the work room keeps them
// (pli_cd30d7e1): a deadline that passed ends its wait and rule 2 applies, and the end of that work
// ends a wait whose worker is already in a later turn. The records decide; this only finds the times
// and writes.
import {
  handedWaitEnded,
  heldRunWaits,
  heldWait,
  nextWaitEnd,
  RUN_WAIT_GRACE_SECONDS,
  waitsRunOut,
  backgroundWorkEnded,
  type HandedWaitEnd,
  type WorkAgent,
  type WorkLedger,
} from "@lervo/repository-knowledge";

import type { WorkRoomPorts } from "./work-room-deliveries.js";
import { readHandedRun } from "./work-wait-files.js";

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

/**
 * What the agent's session started has ended: its other waits here end, woken unless their record
 * is the turn that runs now ({@link backgroundWorkEnded}).
 */
export async function endWatchedWaits(
  ports: WaitPorts,
  root: string,
  agent: WorkAgent,
  running: string | null,
): Promise<void> {
  const ledger = await ports.ledger(root);
  const held = [...ledger.waits.keys()].some((itemId) => heldWait(ledger, itemId) !== null);
  if (held) await ports.move(root, (latest) => backgroundWorkEnded(latest, agent, running));
}

/**
 * Ends each run wait the agent handed Lervo whose end its runner left unwritten (ADR-0727): from its
 * exit file when the program ended, as `lost` when the runner is gone without one or is still not
 * done a grace after the deadline. Only the exit file makes a wait met (rule_71ba2fb3). A write that
 * fails leaves the wait held, and the next look tries again.
 */
export async function endHandedRunWaits(
  ports: WaitPorts & Pick<WorkRoomPorts, "handedRun">,
  root: string,
  ledger: WorkLedger,
): Promise<WorkLedger> {
  const held = heldRunWaits(ledger);
  if (held.length === 0) return ledger;
  const read = ports.handedRun ?? readHandedRun;
  let moved = false;
  for (const { itemId, since, until } of held) {
    const { exit, alive } = await read(root, itemId, since);
    const late = Date.parse(ports.now()) >= Date.parse(until) + RUN_WAIT_GRACE_SECONDS * 1000;
    const end: HandedWaitEnd | null =
      exit !== null
        ? {
            itemId,
            since,
            ended: exit.timedOut ? "timeout" : "met",
            exit: { exitCode: exit.exitCode, signal: exit.signal },
          }
        : alive === false || late
          ? { itemId, since, ended: "lost", exit: null }
          : null;
    if (end === null) continue;
    const move = await ports.move(root, (latest) => handedWaitEnded(latest, end)).catch(() => null);
    moved ||= move?.ok === true && move.events.length > 0;
  }
  return moved ? ports.ledger(root) : ledger;
}
