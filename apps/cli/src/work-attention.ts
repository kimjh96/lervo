// Reads the owner's list of work records for the operating attention report (ADR-0700): what waits
// for the owner, work that does not start, and the repositories whose records cannot be used. A
// repository that calls nobody must not look like one with nothing to do.
import { workRecordEventSchemaVersion, writerEventSchemaVersion } from "@lervo/event-contract";
import { inOneOrder } from "@lervo/name-order-contract";
import { openReadOnlyProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  OPEN_RECORDS,
  openRecords,
  ownersWork,
  WAITING_TOO_LONG_MS,
  type OwnerWork,
  type WorkLedger,
} from "@lervo/repository-knowledge";
import {
  readWorkLedger,
  readWorkLedgerFoldNote,
  readWorkLedgerWithin,
} from "@lervo/repository-knowledge-runtime";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import { inspectEventWriterStage } from "./event-writer-activation-stage.js";
import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { roomSessionRecords } from "./hosted-launch-conversations.js";
import type {
  UnavailableWorkRecords,
  UnkeptWorkLedgerFold,
  WorkAttention,
} from "./work-attention-items.js";
import {
  readTurnsHeldForMemory,
  turnsHeldForMemoryPath,
  turnsWaitForMemoryItems,
} from "./turns-held-for-memory.js";
import { type DefaultBranchReading, onDefaultBranch } from "./work-landed.js";
import { questionsOf, type QuestionAsked } from "./work-question-words.js";
import { readWorkMoveState, workMoveAttentionItems, workMoveStatePath } from "./work-move-state.js";

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Za-z0-9_]{1,64}$/u.test(code) ? code : "read_failed";
}

/** What holds the upgrade of a repository's history back; `work_inactive` when nothing does. */
async function notRaised(root: string): Promise<string> {
  const stage = await inspectEventWriterStage(root);
  return stage.blockers[0]?.code ?? "work_inactive";
}

/** Why the last fold of a repository's work ledger was not kept, or null when it was. */
function unkeptFold(root: string, dataDirectory: string): UnkeptWorkLedgerFold | null {
  const note = readWorkLedgerFoldNote(dataDirectory);
  if (note === null) return null;
  return note === "unknown"
    ? { path: root, reason: "unknown", bytes: null, code: null, seq: null }
    : { path: root, ...note };
}

/** Why the records of a repository cannot be used, and why its fold was not kept. */
export async function unavailableWork(root: string): Promise<{
  readonly records: UnavailableWorkRecords | null;
  readonly fold: UnkeptWorkLedgerFold | null;
}> {
  try {
    const storage = await openReadOnlyProjectStorage(root);
    try {
      if (
        writerEventSchemaVersion(storage.writableEventSchemaVersion) < workRecordEventSchemaVersion
      )
        return {
          records: { path: root, reason: "inactive", code: await notRaised(root) },
          fold: null,
        };
      // Without a kept fold this reads every work event, so the core answers others between pages.
      await readWorkLedgerWithin(storage, Number.POSITIVE_INFINITY);
      return { records: null, fold: unkeptFold(root, storage.paths.data) };
    } finally {
      await storage.close();
    }
  } catch (error) {
    return { records: { path: root, reason: "unreadable", code: codeOf(error) }, fold: null };
  }
}

/**
 * The conversations open work is with that are closed: launch records name them, and every one is
 * retired. Closing a conversation checks its work first, so only old records moved in after it
 * closed are left there.
 */
export async function closedConversations(
  ledger: Pick<WorkLedger, "records">,
  path: string,
): Promise<Set<string>> {
  const named = new Set<string>();
  for (const [, record] of ledger.records.indexed(OPEN_RECORDS))
    if (record.with.kind === "agent") named.add(record.with.workspaceId);
  const closed = new Set<string>();
  for (const workspaceId of named) {
    const records = await roomSessionRecords(path, workspaceId);
    // No record of an agent there says nothing: this host may not run it, or none joined yet.
    if (records.length > 0 && records.every(({ retiredAt }) => retiredAt !== undefined))
      closed.add(workspaceId);
  }
  return closed;
}

/**
 * The commits of open results unchanged for a day, which alone can be listed as `waiting_too_long`
 * for their `landing` wait (ADR-0737), so Git is asked about no other.
 */
export function staleResultCommits(ledger: WorkLedger, now: Date): string[] {
  const commits: string[] = [];
  for (const record of openRecords(ledger)) {
    const commit = record.result?.commit;
    if (commit == null) continue;
    const since = ledger.changedAt.get(record.itemId) ?? record.createdAt;
    if (now.getTime() - Date.parse(since) >= WAITING_TOO_LONG_MS) commits.push(commit);
  }
  return commits;
}

/** The records of this project, and every registered repository whose records cannot be used. */
export async function readWorkAttention(
  storage: Pick<ProjectStorage, "events">,
  repositoryRoot: string,
  now: Date,
  registryPath = defaultRepositoryRegistryPath(),
  movePath = workMoveStatePath(),
  launchesPath = hostedLaunchRecordsPath(),
  onMain: (
    root: string,
    commits: readonly string[],
  ) => Promise<DefaultBranchReading> = onDefaultBranch,
  heldPath = turnsHeldForMemoryPath(),
): Promise<Required<WorkAttention>> {
  const roots = await listRegisteredRepositories(registryPath).catch(() => []);
  const found = await Promise.all(
    roots.map(({ repositoryRoot }) => unavailableWork(repositoryRoot)),
  );
  let work: readonly OwnerWork[] = [];
  let questions: readonly QuestionAsked[] = [];
  let records: WorkLedger["records"] | null = null;
  try {
    const ledger = readWorkLedger(storage);
    records = ledger.records;
    const closed = await closedConversations(ledger, launchesPath).catch(() => new Set<string>());
    // Git is read without a fetch; a commit Git gives no answer for is not taken as on the branch, so a
    // stale approved result is shown rather than hidden.
    const held = (await onMain(repositoryRoot, staleResultCommits(ledger, now))).held;
    work = ownersWork(ledger, now.toISOString(), closed, held);
    questions = await questionsOf(
      ledger,
      work.map(({ record }) => record),
    );
  } catch {
    // The repository itself is listed as unreadable.
  }
  const turnsWaitForMemory = turnsWaitForMemoryItems(
    await readTurnsHeldForMemory(heldPath),
    repositoryRoot,
    records,
  );
  // Work whose turn waits for memory is said with that reason, not as work nobody starts.
  const heldItems = new Set(
    turnsWaitForMemory.flatMap(({ turns }) => (turns ?? []).map(({ workItemId }) => workItemId)),
  );
  const unmoved = await readWorkMoveState(movePath).catch(() => null);
  return {
    work: work.filter(
      ({ reason, record }) => reason !== "waiting" || !heldItems.has(record.itemId),
    ),
    turnsWaitForMemory,
    questions,
    workRecordsUnmoved: workMoveAttentionItems(unmoved, repositoryRoot),
    unavailableWorkRecords: found
      .map(({ records }) => records)
      .filter((item) => item !== null)
      .sort((left, right) => inOneOrder(left.path, right.path)),
    unkeptWorkLedgerFolds: found
      .map(({ fold }) => fold)
      .filter((item) => item !== null)
      .sort((left, right) => inOneOrder(left.path, right.path)),
  };
}
