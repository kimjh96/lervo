import { freshnessCheckoutEdits } from "./freshness-dependencies.js";
import type { FreshnessCycleState } from "./freshness-state-store.js";

/** ADR-0721: what is kept about a finding whose evidence was not whole. */
export type EvidenceRecovery = NonNullable<FreshnessCycleState["evidenceRecovery"]>[string];

/** One failed read is tried once more; after that nothing is left to read. */
const EVIDENCE_READ_ATTEMPTS = 2;

/** Whether a finding's evidence was read as often as it is tried and holds no further page. */
export function evidenceRecoveryExhausted(
  recovery: Pick<EvidenceRecovery, "attempts" | "nextCursor">,
): boolean {
  return recovery.attempts >= EVIDENCE_READ_ATTEMPTS && recovery.nextCursor === null;
}

/** Whether a later cycle still has evidence to read for the finding. */
export const evidenceRecoveryPending = (recovery: EvidenceRecovery): boolean =>
  recovery.narrowed !== true && !evidenceRecoveryExhausted(recovery);

/** How many findings still have evidence to read, and what became of the others. */
export function evidenceRecoveryCounts(recoveries: readonly EvidenceRecovery[]) {
  const narrowed = recoveries.filter((item) => item.narrowed === true).length;
  const pending = recoveries.filter(evidenceRecoveryPending).length;
  return { pending, exhausted: recoveries.length - narrowed - pending, narrowed };
}

/** How many findings had their evidence read to its end in a cycle, without its being whole. */
export function evidenceGivenUpSince(
  before: Readonly<Record<string, EvidenceRecovery>> = {},
  after: Readonly<Record<string, EvidenceRecovery>>,
): number {
  return Object.entries(after).filter(
    ([key, item]) => item.nextCursor === null && item.attempts !== before[key]?.attempts,
  ).length;
}

/** The paths whose uncommitted edit kept a finding from being asked. */
const editedPaths = (recovery: EvidenceRecovery): string[] =>
  (recovery.gaps ?? []).flatMap((gap) =>
    gap.reason === "dependency_edited_in_checkout" && gap.path !== null ? [gap.path] : [],
  );

/**
 * ADR-1070: the recoveries that still stand. One that was given up because of uncommitted edits is
 * dropped once none of its paths is edited, so its finding is asked again. When Git does not
 * answer, every recovery stands until a later cycle.
 */
export async function standingEvidenceRecovery(
  root: string,
  recovery: Readonly<Record<string, EvidenceRecovery>> = {},
): Promise<Record<string, EvidenceRecovery>> {
  const waiting = new Set(
    Object.values(recovery)
      .filter(evidenceRecoveryExhausted)
      .flatMap((item) => editedPaths(item)),
  );
  if (waiting.size === 0) return { ...recovery };
  let edits: Set<string>;
  try {
    edits = new Set(await freshnessCheckoutEdits(root, [...waiting].sort()));
  } catch {
    return { ...recovery };
  }
  // A linked folder that is gone shows as the files that were below it.
  const edited = (path: string) =>
    edits.has(path) || [...edits].some((edit) => edit.startsWith(`${path}/`));
  return Object.fromEntries(
    Object.entries(recovery).filter(([, item]) => {
      const paths = editedPaths(item);
      return !evidenceRecoveryExhausted(item) || paths.length === 0 || paths.some(edited);
    }),
  );
}
