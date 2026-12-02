// The owner's list of work records in the operating attention report (ADR-0700): what waits for the
// owner, work that does not start, and the repositories whose records cannot be used. A repository
// that calls nobody must not look like one with nothing to do.
import type {
  WorkForOwnerAttentionItemV1,
  WorkRecordsUnavailableAttentionItemV1,
  WorkRecordsUnmovedAttentionItemV1,
} from "@lervo/application-contract";
import { workRecordEventSchemaVersion } from "@lervo/event-contract";
import { openReadOnlyProjectStorage, type ProjectStorage } from "@lervo/project-storage";
import { ownersWork, sha256, type OwnerWork } from "@lervo/repository-knowledge";
import { readWorkLedger } from "@lervo/repository-knowledge-runtime";
import {
  defaultRepositoryRegistryPath,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import { inspectEventWriterStage } from "./event-writer-activation-stage.js";
import { readWorkMoveState, workMoveAttentionItems, workMoveStatePath } from "./work-move-state.js";

export interface UnavailableWorkRecords {
  readonly path: string;
  readonly reason: "inactive" | "unreadable";
  readonly code: string;
}

/** What the work records give the attention report. */
export interface WorkAttention {
  readonly work?: readonly OwnerWork[] | null;
  readonly unavailableWorkRecords?: readonly UnavailableWorkRecords[] | null;
  /** Old records that have not become work records. */
  readonly workRecordsUnmoved?: readonly WorkRecordsUnmovedAttentionItemV1[] | null;
}

function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Za-z0-9_]{1,64}$/u.test(code) ? code : "read_failed";
}

const REASONS: Readonly<Record<string, string>> = {
  work_inactive: "it has not tried yet",
  event_writer_backup_failed: "its history could not be backed up first",
  event_writer_recovery_required: "an earlier upgrade was cut off in the middle",
  event_writer_coordinate_invalid: "the file that names its history's format is damaged",
  terminal_hook_reader_stale: "an older Lervo is still set up there",
  event_writer_distributed_activation_required: "another computer also reads its history",
  event_writer_plan_stale: "something there changed while it tried",
};

/** The reason in plain words. */
function plainReason(code: string): string {
  return REASONS[code] ?? "a check did not pass";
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

/** The records of this project, and every registered repository whose records cannot be used. */
export async function readWorkAttention(
  storage: Pick<ProjectStorage, "events">,
  repositoryRoot: string,
  now: Date,
  registryPath = defaultRepositoryRegistryPath(),
  movePath = workMoveStatePath(),
): Promise<Required<WorkAttention>> {
  const roots = await listRegisteredRepositories(registryPath).catch(() => []);
  const found = await Promise.all(roots.map(({ repositoryRoot }) => unavailable(repositoryRoot)));
  let work: readonly OwnerWork[] = [];
  try {
    work = ownersWork(readWorkLedger(storage), now.toISOString());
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

const INSTRUCTION: Readonly<Record<OwnerWork["reason"], string>> = {
  question: "It asks you. Write your answer to the agent in its conversation.",
  stopped: "You stopped it. Write to the agent in its conversation to let it go on.",
  result: "Its result is with you. Write to the agent in its conversation.",
  stuck:
    "No agent moved it. Write to the agent in its conversation what to do, or that it is dropped.",
  not_started:
    "Its turn did not start and is not tried again. Write to the agent in its conversation to go on.",
  limited:
    "The provider's usage limit is reached and it named no reset time. Write to the agent in its conversation when it can go on.",
  waiting:
    "Nobody has started it, although its agent is free. Open Lervo; it starts when the app is connected.",
};

export function workAttentionItems(
  input: WorkAttention,
): (
  | WorkForOwnerAttentionItemV1
  | WorkRecordsUnavailableAttentionItemV1
  | WorkRecordsUnmovedAttentionItemV1
)[] {
  const work = (input.work ?? []).map(({ record, reason, code, since }) => {
    const waits = reason === "waiting";
    const { agentId, workspaceId } = record.worker;
    return {
      schemaVersion: 1 as const,
      kind: "work_for_owner" as const,
      itemId: `work_for_owner_${record.itemId}`,
      state: waits ? ("lervo_debt" as const) : ("action_required" as const),
      workItemId: record.itemId,
      title: record.title,
      reason,
      code,
      agentId,
      workspaceId,
      since,
      actionOwner: waits ? ("host resident" as const) : ("user" as const),
      requiresUserAction: !waits,
      blocking: false,
      instruction: INSTRUCTION[reason],
    };
  });
  const repositories = (input.unavailableWorkRecords ?? []).map(({ path, reason, code }) => ({
    schemaVersion: 1 as const,
    kind: "work_records_unavailable" as const,
    itemId: `work_records_unavailable_${sha256(path).slice(7, 23)}`,
    // Lervo tries again by itself; only records it cannot read need somebody to look.
    state: reason === "inactive" ? ("lervo_debt" as const) : ("action_required" as const),
    path,
    reason,
    code,
    actionOwner: reason === "inactive" ? ("host resident" as const) : ("user" as const),
    requiresUserAction: reason !== "inactive",
    blocking: false,
    instruction:
      reason === "inactive"
        ? `Lervo could not upgrade ${path} yet: ${plainReason(code)}. Agents cannot give each other work there until it does. Lervo tries again each time it starts.`
        : `Lervo could not read the records of ${path}, so no agent is called for work there. Ask an agent to look at it.`,
  }));
  return [...work, ...repositories, ...(input.workRecordsUnmoved ?? [])];
}

/** The owner's step, or the resident's for work that only waits for the app. */
export function workStep(
  item:
    | WorkForOwnerAttentionItemV1
    | WorkRecordsUnavailableAttentionItemV1
    | WorkRecordsUnmovedAttentionItemV1,
) {
  if (item.kind === "work_records_unmoved")
    return {
      actor: "room resident",
      consequence: null,
      waitingSince: item.since,
      recommendation: "Move the old records at the next start of the core",
      inspectCommand: "lervo application attention --json",
    };
  if (item.kind === "work_records_unavailable") {
    const inactive = item.reason === "inactive";
    return {
      actor: inactive ? "room resident" : "owner",
      consequence: inactive ? null : "owner_host_file",
      waitingSince: null,
      recommendation: inactive ? "Upgrade it at the next start" : `Look at ${item.path}`,
      inspectCommand: "lervo application attention --json",
    };
  }
  const waits = item.reason === "waiting";
  return {
    actor: waits ? "room resident" : "owner",
    consequence: waits ? null : "owner_decision",
    waitingSince: item.since,
    recommendation: waits
      ? "Start it when the app is connected"
      : `Write to ${item.agentId} in ${item.workspaceId}`,
    inspectCommand: "lervo application attention --json",
  };
}
