import {
  assertNoKnowledgeMaterializationTransaction,
  type KnowledgeMaterializationSettlement,
  type RepositorySupplementalSource,
  type UnstoredPreparationReport,
} from "@lervo/repository-knowledge";
import { terminalHookKnowledgeMaterializationSettlement } from "./knowledge-materialization-wait.js";
import { captureTerminalRepositorySnapshot } from "./terminal-repository-snapshot.js";

import type { TerminalLifecycleInspection } from "./terminal-hook-contract.js";
import {
  inspectionHistory,
  inspectionScan,
  type KeepReadings,
} from "./terminal-knowledge-lifecycle-readings.js";
import {
  inspectStructuralLifecycle,
  inspectValidationLifecycle,
  TRANSIENT_INSPECTION_FAILURES,
} from "./terminal-knowledge-lifecycle-steps.js";
import {
  readRecordedKnowledgeLifecycle,
  readTerminalKnowledgeLifecycleCacheEntry,
  writeTerminalKnowledgeLifecycleCache,
  type RecordedKnowledgeLifecycle,
  type TerminalKnowledgeLifecycleCacheEntry,
} from "./terminal-knowledge-lifecycle-cache.js";

type LifecycleIssue = TerminalLifecycleInspection["issues"][number];

interface TerminalRepositoryKnowledgeInput {
  root: string;
  repositoryRevision: string;
  supplementalSources: RepositorySupplementalSource[];
  /** Defaults to the hook-bounded wait; foreground commands pass their own settlement. */
  materialization?: KnowledgeMaterializationSettlement | undefined;
  /** Absent, the inspection reads every file and keeps nothing. */
  keepReadings?: KeepReadings | undefined;
  /** Where what could not be stored is said besides `keepReadings`; "result" by default. */
  unstoredTo?: UnstoredPreparationReport | undefined;
}

/**
 * The last lifecycle a complete inspection recorded, for operating attention (ADR-0923): the
 * checkout's own entry when it describes this revision, otherwise the newer of the checkout's and
 * the repository's. The resident keeps only the repository's entry fresh, and a linked worktree
 * has no resident. Null only when neither was ever recorded.
 */
export async function readRecordedTerminalRepositoryKnowledge(
  input: Omit<TerminalRepositoryKnowledgeInput, "supplementalSources"> & {
    /** The registered repository; the checkout itself unless the checkout is a linked worktree. */
    repositoryRoot: string;
  },
): Promise<RecordedKnowledgeLifecycle | null> {
  await (input.materialization ?? terminalHookKnowledgeMaterializationSettlement(input.root)).run(
    () => assertNoKnowledgeMaterializationTransaction({ repositoryRoot: input.root }),
  );
  const { root, repositoryRoot, repositoryRevision } = input;
  const own = await readRecordedKnowledgeLifecycle({ root, repositoryRevision });
  if (own?.current === true || repositoryRoot === root) return own;
  const shared = await readRecordedKnowledgeLifecycle({ root: repositoryRoot, repositoryRevision });
  if (own === null || shared === null) return own ?? shared;
  return shared.current || shared.recordedAt > own.recordedAt ? shared : own;
}

/**
 * What became of one background recording: `repository_changed` when the files moved on while it
 * ran, so its result describes no single state, and `not_recorded` for any other failure.
 */
type KnowledgeLifecycleRecording = "recorded" | "repository_changed" | "not_recorded";

/**
 * Records the lifecycle of the repository's present bytes for the readers above. The resident runs
 * it away from every command. It reads no execution events, as the resident's own currency
 * inspection does not, because collecting them walks the whole event log; a gate that needs them
 * still inspects for itself. It keeps its readings, in a held repository too: like this record,
 * they are rebuildable state of the resident's own (ADR-1107). Nobody asked for it, so a cache it
 * could not store is recorded for attention as a hook's is (ADR-0838).
 */
export async function recordRepositoryKnowledgeLifecycle(
  root: string,
  repositoryRevision: string,
  keepReadings: KeepReadings,
): Promise<KnowledgeLifecycleRecording> {
  const { recorded } = await inspectAndRecord({
    root,
    repositoryRevision,
    supplementalSources: [],
    keepReadings,
    unstoredTo: "record",
  });
  if (recorded) return "recorded";
  // A file that vanished mid-run can also fail the inspection, so the revision decides.
  const revision = await presentRevision(root);
  return revision !== null && revision !== repositoryRevision
    ? "repository_changed"
    : "not_recorded";
}

function presentRevision(root: string): Promise<string | null> {
  return captureTerminalRepositorySnapshot(root)
    .then((snapshot) => snapshot.revision)
    .catch(() => null);
}

/** Lifecycle gates only; drift advisories never block a turn, declaration, or checkpoint. */
export async function inspectTerminalRepositoryKnowledgeLifecycle(
  input: TerminalRepositoryKnowledgeInput,
): Promise<LifecycleIssue[]> {
  return (await inspectTerminalRepositoryKnowledge(input)).issues;
}

/** Lifecycle gates plus bounded, agent-owned document drift advisories for attention. */
export async function inspectTerminalRepositoryKnowledge(
  input: TerminalRepositoryKnowledgeInput,
): Promise<TerminalKnowledgeLifecycleCacheEntry> {
  return (await inspectAndRecord(input)).entry;
}

/** One inspection, and whether the entry for its revision is on disk afterwards. */
async function inspectAndRecord(
  input: TerminalRepositoryKnowledgeInput,
): Promise<{ entry: TerminalKnowledgeLifecycleCacheEntry; recorded: boolean }> {
  await (input.materialization ?? terminalHookKnowledgeMaterializationSettlement(input.root)).run(
    () => assertNoKnowledgeMaterializationTransaction({ repositoryRoot: input.root }),
  );
  const cached = await readTerminalKnowledgeLifecycleCacheEntry(input);
  if (cached !== null) return { entry: cached, recorded: true };
  const reading = await inspectionScan(input).catch(() => undefined);
  const preparedScan = reading?.scan;
  const [structuralIssues, validationIssues] = await inspectionHistory(input, (stalenessGit) => {
    const { root, supplementalSources, keepReadings } = input;
    const documentFacts = reading?.documentFacts;
    const inspected = { root, supplementalSources, preparedScan };
    return Promise.all([
      inspectStructuralLifecycle(inspected),
      inspectValidationLifecycle({ ...inspected, stalenessGit, documentFacts, keepReadings }),
    ]);
  });
  const issues = [...structuralIssues.issues, ...validationIssues.issues];
  const advisories = [...structuralIssues.advisories, ...validationIssues.advisories];
  let recorded = false;
  if (
    preparedScan !== undefined &&
    !issues.some((issue) => TRANSIENT_INSPECTION_FAILURES.has(issue.code))
  ) {
    if ((await presentRevision(input.root)) === input.repositoryRevision) {
      recorded = await writeTerminalKnowledgeLifecycleCache({ ...input, issues, advisories }).then(
        () => true,
        () => false,
      );
    }
  }
  return { entry: { issues, advisories }, recorded };
}
