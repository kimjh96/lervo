// The waits of turns that ended while what they started still runs, as the work room keeps them
// (pli_cd30d7e1): a deadline that passed ends its wait and rule 2 applies, and the end of that work
// ends a wait whose worker is already in a later turn. The records decide; this only finds the times
// and writes.
import {
  HELD_WAITS,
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

import type { WorkRoomPorts } from "./work-room-port-contract.js";
import {
  listHandedRuns,
  readHandedRunExit,
  readHandedRuns,
  stopHandedRunner,
  type HandedRunFiles,
} from "./work-wait-files.js";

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
  const held = ledger.waits
    .indexed(HELD_WAITS)
    .some(([itemId]) => heldWait(ledger, itemId) !== null);
  if (held) await ports.move(root, (latest) => backgroundWorkEnded(latest, agent, running));
}

/**
 * Ends each run wait the agent handed Lervo whose end its runner left unwritten (ADR-0730): from its
 * exit file when the program ended, as `lost` when the runner is gone without one or is still not
 * done a grace after the deadline. Only the exit file makes a wait met (rule_71ba2fb3). It is read
 * again right before a wait is taken for lost: asking `ps` and writing the ends before this one take
 * time, and the program may have ended meanwhile. The waits that
 * hold are told before their files are read, so an end that comes after the read is watched for, and
 * a write that fails is told too, so a later look tries it again (ADR-1049).
 */
export async function endHandedRunWaits(
  ports: WaitPorts & Pick<WorkRoomPorts, "handedRunsLeft" | "runEnds">,
  root: string,
  ledger: WorkLedger,
): Promise<WorkLedger> {
  const held = heldRunWaits(ledger);
  ports.runEnds?.expect(root, held);
  if (held.length === 0) return ledger;
  const read = ports.handedRunsLeft ?? readHandedRuns;
  const readings = await read(root, held);
  let moved = false;
  for (const [index, { itemId, since, until }] of held.entries()) {
    const reading = readings[index]!;
    const late = Date.parse(ports.now()) >= Date.parse(until) + RUN_WAIT_GRACE_SECONDS * 1000;
    const gone = reading.alive === false || late;
    const exit = reading.exit ?? (gone ? await readHandedRunExit(root, { itemId, since }) : null);
    const end: HandedWaitEnd | null =
      exit !== null
        ? {
            itemId,
            since,
            ended: exit.timedOut ? "timeout" : "met",
            exit: { exitCode: exit.exitCode, signal: exit.signal },
          }
        : gone
          ? { itemId, since, ended: "lost", exit: null }
          : null;
    if (end === null) continue;
    const move = await ports
      .move(root, (latest) => handedWaitEnded(latest, end))
      .catch(() => {
        ports.runEnds?.unwritten(root);
        return null;
      });
    moved ||= move?.ok === true && move.events.length > 0;
  }
  return moved ? ports.ledger(root) : ledger;
}

/**
 * A runner whose wait the records do not hold yet may be one `lervo work wait` just started, which
 * writes the wait right after the program runs. It is left alone this long.
 */
const RUNNER_STARTING_MS = 60_000;

/** Whether the records still wait for the runner of `files`. */
function waitedFor(ledger: WorkLedger, { itemId, sinceMs }: HandedRunFiles, now: number): boolean {
  const wait = ledger.waits.get(itemId);
  const since = wait === undefined ? null : Date.parse(wait.since);
  if (since === sinceMs) return wait!.on === "run" && heldWait(ledger, itemId) !== null;
  // Its wait may still be on the way, unless a later one already replaced it.
  return now - sinceMs < RUNNER_STARTING_MS && (since === null || since < sinceMs);
}

/**
 * Stops each runner whose program nobody waits for any more (Bora, #1225): its wait ended, its
 * record left the worker, a new wait replaced it, or it was never written. It runs at each look at
 * the records, as the run waits are read, and polls nothing. A runner that cannot be told alive by
 * its number and start time is never signalled. Answers whether one may still run, so that the next
 * look has to ask again.
 */
export async function stopUnwaitedRunners(
  ports: Pick<WorkRoomPorts, "now" | "handedRuns" | "stopRunner">,
  root: string,
  ledger: WorkLedger,
): Promise<boolean> {
  const runs = await (ports.handedRuns ?? listHandedRuns)(root);
  const now = Date.parse(ports.now());
  const stop = ports.stopRunner ?? stopHandedRunner;
  let left = false;
  for (const files of runs) {
    const stopped = waitedFor(ledger, files, now)
      ? null
      : await stop(root, files).catch(() => "not_signalled" as const);
    left ||= stopped !== "ended";
  }
  return left;
}
