import {
  scanConfiguredKeepingFiles,
  scanConfiguredRepositoryKnowledge,
  withKeptGitHistory,
  type RepositoryKnowledgeLintOptions,
  type RepositoryKnowledgeScan,
  type RepositorySourceUnitIdentity,
  type RepositorySupplementalSource,
  type UnstoredPreparationCache,
  type UnstoredPreparationReport,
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
  /** "result" for a command that names what could not be stored; else attention shows it. */
  unstoredTo?: UnstoredPreparationReport | undefined;
}

/** The scan every step takes, and with kept readings what its documents came to (ADR-1081). */
interface InspectionScanReading {
  scan: InspectionScan;
  documentFacts?: NonNullable<RepositoryKnowledgeLintOptions["documentFacts"]>;
}

export async function inspectionScan(input: InspectionReadings): Promise<InspectionScanReading> {
  const { root, supplementalSources, keepReadings, unstoredTo } = input;
  if (keepReadings === undefined)
    return { scan: (await scanConfiguredRepositoryKnowledge(root, { supplementalSources })).scan };
  const kept = await scanConfiguredKeepingFiles(root, { supplementalSources, unstoredTo });
  keepReadings(kept.unstoredPreparationCaches);
  return { scan: kept.scan, documentFacts: kept.documentFacts };
}

/**
 * Runs an inspection's steps with one set of kept Git histories. Each step asks about its own
 * documents, and storing keeps only what one run asked for, so steps that each kept their own
 * would drop the others'.
 */
export async function inspectionHistory<T>(
  { root, keepReadings, unstoredTo }: InspectionReadings,
  run: (stalenessGit: RepositoryKnowledgeLintOptions["stalenessGit"]) => Promise<T>,
): Promise<T> {
  if (keepReadings === undefined) return run(undefined);
  const { value, unstoredHistories } = await withKeptGitHistory(root, run, unstoredTo);
  keepReadings(unstoredHistories);
  return value;
}
