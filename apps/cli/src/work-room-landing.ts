// ADR-0737, section 4: what a look reads of Git for the work records: which commits of open results
// the default branch holds. A result the owner holds whose approved commit landed closes, an agent
// that waited for such a landing is called once, and the reviewers of one that landed unapproved
// are given a review of what landed (pli_78809554). The rules decide; this reads and writes.
import { landingCommits, resultsLanded, type WorkLedger } from "@lervo/repository-knowledge";

import { approvedCommitsOf } from "./work-landed.js";
import type { WorkRoomPorts } from "./work-room-port-contract.js";

/**
 * ADR-0737, section 4: at each look, a result the owner holds whose approved commit Git says the
 * default branch holds closes, an agent that waited for such a landing is called once, and each
 * reviewer whose word holds a landed result is given a review of what landed, once.
 */
export async function closeLanded(
  ports: Pick<WorkRoomPorts, "ledger" | "landed" | "move" | "onMain" | "now">,
  root: string,
  ledger: WorkLedger,
): Promise<WorkLedger> {
  const commits = landingCommits(ledger);
  if (ports.onMain === undefined || commits.length === 0) return ledger;
  const onMain = await ports.onMain(root, commits);
  if (onMain.size === 0) return ledger;
  // The approvals of these results, so one of a rebased copy or of a later commit that carries a
  // result counts at the look as it does when `lervo work done` takes it (pli_7b9dc1e7).
  const judged = [...ledger.records.values()]
    .filter(({ state, result }) => state === "open" && onMain.has(result?.commit ?? ""))
    .map(({ itemId }) => itemId);
  const landed = (await ports.landed(root, [...onMain], approvedCommitsOf(ledger, judged))).landed;
  const moved = await ports
    .move(root, (latest) => resultsLanded(latest, onMain, { landed, now: ports.now() }))
    .catch(() => null);
  return moved?.ok === true && moved.events.length > 0 ? ports.ledger(root) : ledger;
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
  return ports.onMain(root, commits);
}
