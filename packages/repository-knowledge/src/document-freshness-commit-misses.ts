// Which of the commit gate's misses a turn end makes up for (ADR-0716): the gate records a miss
// before the commit exists, so the commit that followed is found by where HEAD was.
import { clearDocumentFreshnessUncheckedChanges } from "./document-freshness-unchecked-store.js";

export interface DocumentFreshnessCommitStart {
  /** The commit HEAD was on when the commit was made. */
  from: string;
  /** The commit that was made, or the one that replaced it when the turn amended it. */
  commit: string;
}

/**
 * Removes the commit gate's misses this turn end made up for: those of this checkout and turn whose
 * commit started where a checked commit did. A start that a commit left unchecked shares, such as
 * one on another branch, tells the two apart no more, so its misses stay, as does a miss that names
 * no start. A clear that fails keeps a record too many, never one too few.
 */
export async function clearMissesOfCheckedCommits(
  stateRoot: string,
  turn: {
    starts: readonly DocumentFreshnessCommitStart[];
    checked: ReadonlySet<string>;
    checkoutDigest: string;
    turnStartedAt: Date;
    now: Date;
  },
): Promise<void> {
  const starts = new Set<string>();
  for (const { from, commit } of turn.starts) if (turn.checked.has(commit)) starts.add(from);
  for (const { from, commit } of turn.starts) if (!turn.checked.has(commit)) starts.delete(from);
  await clearDocumentFreshnessUncheckedChanges(
    stateRoot,
    (missed) =>
      missed.enforcementPoint === "commit_gate" &&
      missed.checkoutDigest === turn.checkoutDigest &&
      missed.baseRevision !== undefined &&
      starts.has(missed.baseRevision) &&
      Date.parse(missed.occurredAt) >= turn.turnStartedAt.getTime() &&
      Date.parse(missed.occurredAt) <= turn.now.getTime(),
  ).catch(() => undefined);
}
