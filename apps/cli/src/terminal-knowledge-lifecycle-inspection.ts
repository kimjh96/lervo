import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";

import {
  answerApartFromCode,
  assertNoKnowledgeMaterializationTransaction,
  sha256,
  type AnswerApartFromCode,
  type KnowledgeMaterializationSettlement,
} from "@lervo/repository-knowledge";
import { terminalHookKnowledgeMaterializationSettlement } from "./knowledge-materialization-wait.js";
import { captureTerminalRepositorySnapshot } from "./terminal-repository-snapshot.js";

import {
  RepositorySnapshotError,
  sameRepositoryMoment,
  type CapturedRepositorySnapshot,
} from "@lervo/orchestrator";

import { inspectedMoment, type InspectedMoment } from "./inspected-moment.js";
import { detachedRunFailureCode } from "@lervo/repository-knowledge-runtime";
import type { TerminalLifecycleInspection } from "./terminal-hook-contract.js";
import {
  inspectionHistory,
  inspectionScan,
  type InspectionScan,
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
  readTerminalKnowledgeLifecycleGates,
  writeTerminalKnowledgeLifecycleCache,
  type RecordedKnowledgeLifecycle,
  type TerminalKnowledgeLifecycleCacheEntry,
} from "./terminal-knowledge-lifecycle-cache.js";
import { failureIdentity } from "./work-save-failures.js";

type LifecycleIssue = TerminalLifecycleInspection["issues"][number];

interface TerminalRepositoryKnowledgeInput {
  root: string;
  /** A capture of `root` from before the inspection; a result is recorded for its revision. */
  repository: CapturedRepositorySnapshot;
  /** Defaults to the hook-bounded wait; foreground commands pass their own settlement. */
  materialization?: KnowledgeMaterializationSettlement | undefined;
  /** Absent, the inspection reads every file and keeps nothing. */
  keepReadings?: KeepReadings | undefined;
}

/**
 * The last lifecycle a complete inspection recorded, for operating attention (ADR-0923): the
 * checkout's own entry when it describes this moment, otherwise the newer of the checkout's and
 * the repository's. The resident keeps only the repository's entry fresh, and a linked worktree
 * has no resident. Null only when neither was ever recorded.
 */
export async function readRecordedTerminalRepositoryKnowledge(
  input: Pick<TerminalRepositoryKnowledgeInput, "root" | "repository" | "materialization"> & {
    /** The registered repository; the checkout itself unless the checkout is a linked worktree. */
    repositoryRoot: string;
  },
): Promise<RecordedKnowledgeLifecycle | null> {
  await (input.materialization ?? terminalHookKnowledgeMaterializationSettlement(input.root)).run(
    () => assertNoKnowledgeMaterializationTransaction({ repositoryRoot: input.root }),
  );
  const { root, repositoryRoot, repository } = input;
  const own = await readRecordedKnowledgeLifecycle({ root, repository });
  if (own?.current === true || repositoryRoot === root) return own;
  const shared = await readRecordedKnowledgeLifecycle({
    root: repositoryRoot,
    checkoutRoot: root,
    repository,
  });
  if (own === null || shared === null) return own ?? shared;
  return shared.current || shared.recordedAt > own.recordedAt ? shared : own;
}

/**
 * What became of one background recording: `repository_changed` when the files moved on while it
 * ran, put back or not, so its result describes no single state, and `not_recorded` for any other
 * failure, with the fixed code of why first in `code`.
 */
export type KnowledgeLifecycleRecording =
  | { readonly status: "recorded" }
  | { readonly status: "repository_changed" }
  | { readonly status: "not_recorded"; readonly code: string };

const RECORDED: KnowledgeLifecycleRecording = { status: "recorded" };
const REPOSITORY_CHANGED: KnowledgeLifecycleRecording = { status: "repository_changed" };

/** An error that names its own place leads with it, since its code alone does not tell places apart. */
function notRecorded(error: unknown): KnowledgeLifecycleRecording {
  const why = detachedRunFailureCode(error);
  const { code } = failureIdentity(error);
  return {
    status: "not_recorded",
    code: code === null || why.includes(code) ? why : `${code}: ${why}`,
  };
}

/**
 * Records the lifecycle of the repository's present bytes for the readers above. The resident runs
 * it away from every command. It keeps its readings, in a held repository too: like this record,
 * they are rebuildable state of the resident's own (ADR-1107). Nobody asked for it, so a cache it
 * could not store is recorded for attention as a hook's is (ADR-0838).
 */
export async function recordRepositoryKnowledgeLifecycle(
  root: string,
  repositoryRevision: string,
  keepReadings: KeepReadings,
): Promise<KnowledgeLifecycleRecording> {
  const repository = await present(root);
  if ("status" in repository) return repository;
  if (repository.revision !== repositoryRevision) return REPOSITORY_CHANGED;
  const input = { root, repository, keepReadings };
  return settledMoment(input)
    .then((moment) => inspectAndRecord(input, moment))
    .then(({ recording }) => recording, notRecorded);
}

/** The repository now, or why nothing can be recorded for it. */
function present(root: string): Promise<CapturedRepositorySnapshot | KnowledgeLifecycleRecording> {
  return captureTerminalRepositorySnapshot(root).catch((error: unknown) =>
    error instanceof RepositorySnapshotError && MOVED_WHILE_CAPTURED.has(error.fault)
      ? REPOSITORY_CHANGED
      : notRecorded(error),
  );
}

/** A capture that failed for one of these met a write, so a later one can succeed. */
const MOVED_WHILE_CAPTURED: ReadonlySet<RepositorySnapshotError["fault"]> = new Set([
  "file_changed",
  "git_head_changed",
] as const);

/**
 * Whether an inspection read the files of its revision and no others. A file that was changed and
 * put back leaves the revision as it was, so the captures must also agree that nobody wrote one,
 * and on HEAD, whose history some findings read, and what is read outside the revision must be as
 * it was in `moment`.
 * A file that came and went is in neither capture, so the scan is asked for those it read.
 */
async function readOnlyTheRevision(
  root: string,
  {
    repository,
    moment,
    scan,
  }: {
    repository: CapturedRepositorySnapshot;
    moment: InspectedMoment;
    scan: InspectionScan | undefined;
  },
): Promise<KnowledgeLifecycleRecording> {
  const now = await present(root);
  if ("status" in now) return now;
  if (!sameRepositoryMoment(repository, now)) return REPOSITORY_CHANGED;
  const before = moment.unrevisedInputs;
  const after = (await inspectedMoment(root, now)).unrevisedInputs;
  if (before.digest === null) return notRecorded(before.error);
  if (after.digest === null) return notRecorded(after.error);
  if (after.digest !== before.digest) return REPOSITORY_CHANGED;
  const others = (scan?.sources ?? []).filter(
    ({ path, origin }) => origin === undefined && !Object.hasOwn(repository.files, path),
  );
  // The capture leaves out paths that a scan may read, so these files are looked at themselves.
  const looks = await Promise.all(others.map((source) => lookedAt(root, source)));
  if (looks.includes("moved")) return REPOSITORY_CHANGED;
  const unseen = looks.find((look) => typeof look === "object");
  return unseen === undefined ? RECORDED : notRecorded(unseen.unseen);
}

/** Lifecycle gates only; drift advisories never block a turn, declaration, or checkpoint. */
export async function inspectTerminalRepositoryKnowledgeLifecycle(
  input: TerminalRepositoryKnowledgeInput,
): Promise<LifecycleIssue[]> {
  return (await inspectTerminalRepositoryKnowledge(input)).issues;
}

/**
 * The gates for the end of a declared turn: those its declaration found for these files, also after
 * a commit of them. It inspects only when none are recorded for the files (ADR-1165).
 */
export async function inspectDeclaredTurnKnowledgeGates(
  input: TerminalRepositoryKnowledgeInput,
): Promise<LifecycleIssue[]> {
  const recordedFor = await settledMoment(input);
  const recorded = await readTerminalKnowledgeLifecycleGates(recordedFor);
  return recorded ?? (await inspectAndRecord(input, recordedFor)).entry.issues;
}

/** Lifecycle gates plus bounded, agent-owned document drift advisories for attention. */
export async function inspectTerminalRepositoryKnowledge(
  input: TerminalRepositoryKnowledgeInput,
): Promise<TerminalKnowledgeLifecycleCacheEntry> {
  return (await inspectAndRecord(input, await settledMoment(input))).entry;
}

/**
 * Whether a file still holds what the scan read of it. Without a hash only its path and size, or
 * that it is no text, decided it. `unseen` holds why the look itself failed, which says nothing.
 */
async function lookedAt(
  root: string,
  { path, contentHash }: InspectionScan["sources"][number],
): Promise<"same" | "moved" | { unseen: unknown }> {
  const file = resolve(root, path);
  try {
    if (contentHash === null) await lstat(file);
    else if (sha256(await readFile(file)) !== contentHash) return "moved";
    return "same";
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return code === "ENOENT" || code === "ENOTDIR" ? "moved" : { unseen: error };
  }
}

/** What an entry for this input names, once no knowledge write is under way. */
async function settledMoment(
  input: TerminalRepositoryKnowledgeInput,
): Promise<Parameters<typeof readTerminalKnowledgeLifecycleCacheEntry>[0]> {
  await (input.materialization ?? terminalHookKnowledgeMaterializationSettlement(input.root)).run(
    () => assertNoKnowledgeMaterializationTransaction({ repositoryRoot: input.root }),
  );
  const { root, repository } = input;
  return { root, moment: await inspectedMoment(root, repository) };
}

/** One inspection, and what became of its record: `recorded` when the entry is on disk. */
async function inspectAndRecord(
  input: TerminalRepositoryKnowledgeInput,
  recordedFor: Awaited<ReturnType<typeof settledMoment>>,
): Promise<{
  entry: TerminalKnowledgeLifecycleCacheEntry;
  recording: KnowledgeLifecycleRecording;
}> {
  const { root, repository, keepReadings } = input;
  const { moment } = recordedFor;
  const cached = await readTerminalKnowledgeLifecycleCacheEntry(recordedFor);
  if (cached !== null) return { entry: cached, recording: RECORDED };
  const { reading, unread } = await inspectionScan(input).then(
    (scanned) => ({ reading: scanned, unread: null }),
    // The steps scan for themselves then; what they find answers the caller and is not recorded.
    (error: unknown) => ({ reading: undefined, unread: notRecorded(error) }),
  );
  const preparedScan = reading?.scan;
  const [
    structuralIssues,
    { holdsUntil, generatedOutputsHold, answersUnread, ...validationIssues },
  ] = await inspectionHistory(input, (stalenessGit) => {
    const documentFacts = reading?.documentFacts;
    const preparedConcepts = reading?.preparedConcepts;
    const inspected = { root, preparedScan, preparedConcepts };
    return Promise.all([
      inspectStructuralLifecycle({
        ...inspected,
        documentFacts,
        generations: reading?.generations,
      }),
      inspectValidationLifecycle({
        ...inspected,
        ...{ stalenessGit, documentFacts, keepReadings },
      }),
    ]);
  });
  const issues = [...structuralIssues.issues, ...validationIssues.issues];
  const advisories = [...structuralIssues.advisories, ...validationIssues.advisories];
  const entry = { issues, advisories };
  const { apartFromCode, untold } = await (
    preparedScan === undefined || !generatedOutputsHold
      ? Promise.resolve(null)
      : restsApartFromCode(root, preparedScan, structuralIssues.code)
  ).then(
    (told) => ({ apartFromCode: told, untold: null }),
    (error: unknown) => ({ apartFromCode: null, untold: notRecorded(error) }),
  );
  let recording = await readOnlyTheRevision(root, { repository, moment, scan: preparedScan });
  if (recording.status === "recorded")
    recording =
      unread ??
      unfinishedStep(issues) ??
      // Without them the drift may name documents a review settled, so the next one asks again.
      (answersUnread === null ? null : { status: "not_recorded", code: answersUnread }) ??
      untold ??
      (await store({ ...recordedFor, ...entry, holdsUntil, apartFromCode }));
  return { entry, recording };
}

/** Why an inspection with a failed step is not recorded; null when every step finished. */
function unfinishedStep(issues: readonly LifecycleIssue[]): KnowledgeLifecycleRecording | null {
  const failed = issues.find(({ code }) => TRANSIENT_INSPECTION_FAILURES.has(code));
  if (failed === undefined) return null;
  const why = failed.detail ?? failed.cause?.code ?? failed.cause?.errorName ?? "unknown";
  return { status: "not_recorded", code: `${failed.code}: ${why}` };
}

/** What the answer rests on besides code (ADR-1191); null when some code could change it. */
async function restsApartFromCode(
  root: string,
  scan: InspectionScan,
  code: Awaited<ReturnType<typeof inspectStructuralLifecycle>>["code"],
): Promise<AnswerApartFromCode | null> {
  if (code === "read") return null;
  const generationAsked = code === "tells_the_generation";
  return answerApartFromCode({ repositoryRoot: root, scan, generationAsked });
}

function store(
  entry: Parameters<typeof writeTerminalKnowledgeLifecycleCache>[0],
): Promise<KnowledgeLifecycleRecording> {
  return writeTerminalKnowledgeLifecycleCache(entry).then(() => RECORDED, notRecorded);
}
