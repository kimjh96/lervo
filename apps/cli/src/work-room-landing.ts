// ADR-0737, section 4: what a look reads of Git for the work records: which commits of open results
// the default branch holds. A result the owner holds whose approved commit landed closes, an agent
// that waited for such a landing is called once, and the reviewers of one that landed unapproved
// are given a review of what landed (pli_78809554). A wait handed with `--landed` is met when its
// commit landed. The rules decide; this reads and writes.
import {
  openRecords,
  handedWaitEnded,
  heldLandedWaits,
  landedRanges,
  landingCommits,
  resultsLanded,
  type WorkLedger,
} from "@lervo/repository-knowledge";

import { approvedCommitsOf } from "./work-landed.js";
import type { WorkRoomPorts } from "./work-room-port-contract.js";

/**
 * ADR-0737, section 4: at each look, a result the owner holds whose approved commit Git says the
 * default branch holds closes, an agent that waited for such a landing is called once, and each
 * reviewer whose word holds a landed result is given a review of what landed, once.
 */
export async function closeLanded(
  ports: Pick<WorkRoomPorts, "ledger" | "landed" | "landedFollows" | "move" | "onMain" | "now">,
  root: string,
  ledger: WorkLedger,
): Promise<WorkLedger> {
  const commits = landingCommits(ledger);
  if (ports.onMain === undefined || commits.length === 0) return ledger;
  // A commit Git gave no answer for does not close: nothing closes on a guess.
  const onMain = (await ports.onMain(root, commits)).held;
  if (onMain.size === 0) return ledger;
  // The approvals of these results, so one of a rebased copy or of a later commit that carries a
  // result counts at the look as it does when `lervo work done` takes it (pli_7b9dc1e7).
  const judged = openRecords(ledger)
    .filter(({ result }) => onMain.has(result?.commit ?? ""))
    .map(({ itemId }) => itemId);
  const landed = (await ports.landed(root, [...onMain], approvedCommitsOf(ledger, judged))).landed;
  // Asked only for the reviews this look starts, so a look that starts none asks Git nothing more.
  const ranges = landedRanges(ledger, onMain, landed);
  const follows = ranges.length === 0 ? undefined : await ports.landedFollows?.(root, ranges);
  const look = { landed, ...(follows === undefined ? {} : { follows }) };
  const moved = await ports
    .move(root, (latest) => resultsLanded(latest, onMain, { ...look, now: ports.now() }))
    .catch(() => null);
  return moved?.ok === true && moved.events.length > 0 ? ports.ledger(root) : ledger;
}

/**
 * ADR-0737, section 7: at each look, each landed wait whose commit Git says the default branch
 * holds is met, and its worker is called once. Any other wait holds until its deadline. There, one
 * Git gave no answer for ends lost, since nothing said whether it landed (pli_20e2ba47); the rest
 * time out when the core ends waits that ran out. A write that fails leaves the wait held, and the
 * next look tries again.
 */
export async function endLandedWaits(
  ports: Pick<WorkRoomPorts, "ledger" | "move" | "onMain" | "now">,
  root: string,
  ledger: WorkLedger,
): Promise<WorkLedger> {
  const held = heldLandedWaits(ledger);
  if (ports.onMain === undefined || held.length === 0) return ledger;
  const reading = await ports.onMain(
    root,
    held.map(({ commit }) => commit),
  );
  const now = Date.parse(ports.now());
  let moved = false;
  for (const { itemId, since, until, commit } of held) {
    const ended = reading.held.has(commit)
      ? "met"
      : reading.unknown.has(commit) && now >= Date.parse(until)
        ? "lost"
        : null;
    if (ended === null) continue;
    const end = { itemId, since, ended, exit: null } as const;
    const move = await ports.move(root, (latest) => handedWaitEnded(latest, end)).catch(() => null);
    moved ||= move?.ok === true && move.events.length > 0;
  }
  return moved ? ports.ledger(root) : ledger;
}

/** The commits of these records' results that the default branch holds, or null without Git. */
export async function onMainOf(
  ports: Pick<WorkRoomPorts, "ledger" | "onMain">,
  root: string,
  itemIds: readonly string[],
): Promise<ReadonlySet<string> | null> {
  if (ports.onMain === undefined) return null;
  const ledger = await ports.ledger(root);
  const commits = itemIds.flatMap((itemId) => {
    const commit = ledger.records.get(itemId)?.result?.commit;
    return commit == null ? [] : [commit];
  });
  return (await ports.onMain(root, commits)).held;
}
