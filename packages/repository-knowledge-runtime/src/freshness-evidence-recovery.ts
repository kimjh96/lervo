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
  recovery: Readonly<Record<string, EvidenceRecovery>>,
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
