// Reads the owner's list of work records for the operating attention report (ADR-0700): what waits
// for the owner, work that does not start, and the repositories whose records cannot be used. A
// repository that calls nobody must not look like one with nothing to do.
import { workRecordEventSchemaVersion } from "@lervo/event-contract";
import { openReadOnlyProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import {
  ownersWork,
  WAITING_TOO_LONG_MS,
  type OwnerWork,
  type WorkLedger,
} from "@lervo/repository-knowledge";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import { inspectEventWriterStage } from "./event-writer-activation-stage.js";
import { hostedLaunchRecordsPath } from "./hosted-launch-records.js";
import { roomSessionRecords } from "./hosted-launch-conversations.js";
import type { UnavailableWorkRecords, WorkAttention } from "./work-attention-items.js";
import { type DefaultBranchReading, onDefaultBranch } from "./work-landed.js";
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

/** Why the records of a repository cannot be used, or null when they can. */
async function unavailable(root: string): Promise<UnavailableWorkRecords | null> {
  try {
    const storage = await openReadOnlyProjectStorage(root);
    try {
      if ((storage.writableEventSchemaVersion ?? 1) < workRecordEventSchemaVersion)
        return { path: root, reason: "inactive", code: await notRaised(root) };
      readWorkLedger(storage);
      return null;
    } finally {
      await storage.close();
    }
  } catch (error) {
    return { path: root, reason: "unreadable", code: codeOf(error) };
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
  for (const record of ledger.records.values())
    if (record.state === "open" && record.with.kind === "agent") named.add(record.with.workspaceId);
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
  for (const record of ledger.records.values()) {
    const commit = record.result?.commit;
    if (record.state !== "open" || commit == null) continue;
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
): Promise<Required<WorkAttention>> {
  const roots = await listRegisteredRepositories(registryPath).catch(() => []);
  const found = await Promise.all(roots.map(({ repositoryRoot }) => unavailable(repositoryRoot)));
  let work: readonly OwnerWork[] = [];
  try {
    const ledger = readWorkLedger(storage);
    const closed = await closedConversations(ledger, launchesPath).catch(() => new Set<string>());
    // Git is read without a fetch; a commit Git gives no answer for is not taken as on the branch, so a
    // stale approved result is shown rather than hidden.
    const held = (await onMain(repositoryRoot, staleResultCommits(ledger, now))).held;
    work = ownersWork(ledger, now.toISOString(), closed, held);
  } catch {
    // The repository itself is listed as unreadable.
  }
  const unmoved = await readWorkMoveState(movePath).catch(() => null);
  return {
    work,
    workRecordsUnmoved: workMoveAttentionItems(unmoved, repositoryRoot),
    unavailableWorkRecords: found
      .filter((item) => item !== null)
      .sort((left, right) => left.path.localeCompare(right.path)),
  };
}
