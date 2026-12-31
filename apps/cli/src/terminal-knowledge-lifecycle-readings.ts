import {
  scanConfiguredKeepingFiles,
  scanConfiguredRepositoryKnowledge,
  withKeptGitHistory,
  type RecordedGenerations,
  type RepositoryKnowledgeLintOptions,
  type RepositoryKnowledgeScan,
  type RepositorySourceUnitIdentity,
  type RepositorySupplementalSource,
  type UnstoredPreparationCache,
} from "@lervo/repository-knowledge";

/** The one scan an inspection judges by; its steps read no more of a unit than its identity. */
export type InspectionScan = RepositoryKnowledgeScan<RepositorySourceUnitIdentity>;

/**
 * Given by a command, or by the resident's recording: the inspection takes what each unchanged file
 * and Git history came to from the caches a query and a lint keep, and stores its own (ADR-1107).
 * It is told which of them could not be stored.
 */
export type KeepReadings = (unstored: readonly UnstoredPreparationCache[]) => void;

interface InspectionReadings {
  root: string;
  supplementalSources: RepositorySupplementalSource[];
  /** Absent, the inspection reads every file and keeps nothing. */
  keepReadings?: KeepReadings | undefined;
}

/** The scan every step takes, and with kept readings what its documents came to (ADR-1081) and
 * the concept registry they all ask (ADR-1107). */
interface InspectionScanReading {
  scan: InspectionScan;
  documentFacts?: NonNullable<RepositoryKnowledgeLintOptions["documentFacts"]>;
  preparedConcepts?: RepositoryKnowledgeLintOptions["preparedConcepts"];
  generations?: RecordedGenerations;
}

export async function inspectionScan(input: InspectionReadings): Promise<InspectionScanReading> {
  const { root, supplementalSources, keepReadings } = input;
  if (keepReadings === undefined)
    return { scan: (await scanConfiguredRepositoryKnowledge(root, { supplementalSources })).scan };
  const kept = await scanConfiguredKeepingFiles(root, { supplementalSources });
  keepReadings(kept.unstoredPreparationCaches);
  const { scan, documentFacts, preparedConcepts, generations } = kept;
  return { scan, documentFacts, preparedConcepts, generations };
}

/**
 * Runs an inspection's steps with one set of kept Git histories. Each step asks about its own
 * documents, and storing keeps only what one run asked for, so steps that each kept their own
 * would drop the others'.
 */
export async function inspectionHistory<T>(
  { root, keepReadings }: InspectionReadings,
  run: (stalenessGit: RepositoryKnowledgeLintOptions["stalenessGit"]) => Promise<T>,
): Promise<T> {
  if (keepReadings === undefined) return run(undefined);
  const { value, unstoredHistories } = await withKeptGitHistory(root, run);
  keepReadings(unstoredHistories);
  return value;
}
