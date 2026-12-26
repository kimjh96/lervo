// The owner's list of work records as attention items, and whose step each is (ADR-0700). It reads
// nothing: the terminal hook builds its context from it, so it must not bring the stores with it.
import { createHash } from "node:crypto";

import type {
  TurnsWaitForMemoryAttentionItemV1,
  WorkForOwnerAttentionItemV1,
  WorkLedgerFoldUnkeptAttentionItemV1,
  WorkRecordsUnavailableAttentionItemV1,
  WorkRecordsUnmovedAttentionItemV1,
} from "@lervo/application-contract";
import type { OwnerWork } from "@lervo/repository-knowledge";

import type { QuestionAsked } from "./work-question-words.js";

export interface UnavailableWorkRecords {
  readonly path: string;
  readonly reason: "inactive" | "unreadable";
  readonly code: string;
}

/** A repository whose work ledger fold was not kept, and why (see the attention item). */
export type UnkeptWorkLedgerFold = Pick<
  WorkLedgerFoldUnkeptAttentionItemV1,
  "path" | "reason" | "bytes" | "code" | "seq"
>;

/** What the work records give the attention report. */
export interface WorkAttention {
  readonly work?: readonly OwnerWork[] | null;
  /** What the listed questions ask when their titles do not say it (pli_eb6c143a). */
  readonly questions?: readonly QuestionAsked[] | null;
  readonly unavailableWorkRecords?: readonly UnavailableWorkRecords[] | null;
  readonly unkeptWorkLedgerFolds?: readonly UnkeptWorkLedgerFold[] | null;
  /** Old records that have not become work records. */
  readonly workRecordsUnmoved?: readonly WorkRecordsUnmovedAttentionItemV1[] | null;
  /** The turns the core holds back while this computer is short of memory. */
  readonly turnsWaitForMemory?: readonly TurnsWaitForMemoryAttentionItemV1[] | null;
}

const REASONS: Readonly<Record<string, string>> = {
  event_writer_backup_failed: "its history could not be backed up first",
  event_writer_recovery_required: "an earlier upgrade was cut off in the middle",
  event_writer_coordinate_invalid: "the file that names its history's format is damaged",
  terminal_hook_reader_stale: "an older Lervo is still set up there",
  event_writer_distributed_activation_required: "another computer also reads its history",
  event_writer_plan_stale: "something there changed while it tried",
};

/** Says that Lervo has not tried, rather than that it could not, when nothing held it back. */
function instructionOf(path: string, reason: "inactive" | "unreadable", code: string): string {
  if (reason === "unreadable")
    return `Lervo could not read the records of ${path}, so no agent is called for work there. Ask an agent to look at it.`;
  const until = "Agents cannot give each other work there until it does.";
  return code === "work_inactive"
    ? `Lervo has not upgraded ${path} yet. ${until} Lervo upgrades it the next time it starts.`
    : `Lervo could not upgrade ${path} yet: ${plainReason(code)}. ${until} Lervo tries again each time it starts.`;
}

/** The reason in plain words. */
function plainReason(code: string): string {
  return REASONS[code] ?? "a check did not pass";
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
  waiting_too_long:
    "Its result has no approval and no open review, so it waits for its holder to ask for one. Write to the agent in its conversation to open a review, or that the work is dropped.",
  conversation_closed:
    "Its conversation is closed, so no agent takes it up there. Tell an agent in an open conversation to take it over, or that it is dropped.",
};

/** A `landing` wait that stood for a day: its approved commit is not on the default branch. */
const LANDING_TOO_LONG =
  "Its result names an approved commit that the default branch has not held for a day. Lervo runs no fetch, so a merge on the forge shows only after a fetch. Fetch main, or write to the agent in its conversation to merge it, or that the work is dropped.";

function instructionFor(reason: OwnerWork["reason"], code: string | null): string {
  return reason === "waiting_too_long" && code === "landing"
    ? LANDING_TOO_LONG
    : INSTRUCTION[reason];
}

type WorkAttentionItem =
  | WorkForOwnerAttentionItemV1
  | WorkRecordsUnavailableAttentionItemV1
  | WorkRecordsUnmovedAttentionItemV1
  | TurnsWaitForMemoryAttentionItemV1
  | WorkLedgerFoldUnkeptAttentionItemV1;

/** Why the fold was not kept, in plain words. */
function unkeptBecause({ reason, bytes, code }: UnkeptWorkLedgerFold): string {
  switch (reason) {
    case "over_bound":
      return `it is ${bytes === null ? "larger" : `${Math.ceil(bytes / 1024 / 1024)} MiB, larger`} than a fold is kept at`;
    case "unwritable":
      return `the folder refused it${code === null ? "" : ` (${code})`}`;
    case "unencodable":
      return "it holds a value the fold file cannot keep";
    case "no_code_identity":
      return "the installed code that folds it could not be identified";
    case "busy":
      return "another process kept writing it";
    case "unknown":
      return "the note of why could not be read";
  }
}

function unkeptFoldItem(fold: UnkeptWorkLedgerFold): WorkLedgerFoldUnkeptAttentionItemV1 {
  const owners = fold.reason === "unwritable";
  return {
    schemaVersion: 1,
    kind: "work_ledger_fold_unkept",
    itemId: `work_ledger_fold_unkept_${createHash("sha256").update(fold.path).digest("hex").slice(0, 16)}`,
    state: owners ? "action_required" : "lervo_debt",
    ...fold,
    actionOwner: owners ? "user" : "agent",
    requiresUserAction: owners,
    blocking: false,
    instruction: `Lervo could not keep the work ledger fold of ${fold.path}: ${unkeptBecause(fold)}. Every work command there reads all its work events again, which takes longer as they grow. ${owners ? "Let Lervo write the work-ledger folder in its data folder; the next work command keeps the fold." : "Lervo keeps one again once a fold fits; an agent should look at it."}`,
  };
}

export function workAttentionItems(input: WorkAttention): WorkAttentionItem[] {
  const work = (input.work ?? []).map(({ record, reason, code, since }) => {
    const waits = reason === "waiting";
    const { agentId, workspaceId } = record.worker;
    const asked =
      reason === "question"
        ? input.questions?.find(({ itemId }) => itemId === record.itemId)
        : undefined;
    return {
      schemaVersion: 1 as const,
      kind: "work_for_owner" as const,
      itemId: `work_for_owner_${record.itemId}`,
      state: waits ? ("lervo_debt" as const) : ("action_required" as const),
      workItemId: record.itemId,
      title: record.title,
      reason,
      code,
      question: asked === undefined ? null : { words: asked.words },
      agentId,
      workspaceId,
      since,
      actionOwner: waits ? ("host resident" as const) : ("user" as const),
      requiresUserAction: !waits,
      blocking: false,
      instruction: instructionFor(reason, code),
    };
  });
  const repositories = (input.unavailableWorkRecords ?? []).map(({ path, reason, code }) => ({
    schemaVersion: 1 as const,
    kind: "work_records_unavailable" as const,
    itemId: `work_records_unavailable_${createHash("sha256").update(path).digest("hex").slice(0, 16)}`,
    // Lervo tries again by itself; only records it cannot read need somebody to look.
    state: reason === "inactive" ? ("lervo_debt" as const) : ("action_required" as const),
    path,
    reason,
    code,
    actionOwner: reason === "inactive" ? ("host resident" as const) : ("user" as const),
    requiresUserAction: reason !== "inactive",
    blocking: false,
    instruction: instructionOf(path, reason, code),
  }));
  return [
    ...work,
    ...repositories,
    ...(input.workRecordsUnmoved ?? []),
    ...(input.turnsWaitForMemory ?? []),
    ...(input.unkeptWorkLedgerFolds ?? []).map(unkeptFoldItem),
  ];
}

/** The owner's step, or the resident's for work that only waits for the app. */
export function workStep(item: WorkAttentionItem) {
  if (item.kind === "work_ledger_fold_unkept") {
    const owners = item.reason === "unwritable";
    return {
      actor: owners ? "owner" : "agent",
      consequence: owners ? "owner_host_file" : null,
      waitingSince: null,
      recommendation: owners
        ? `Let Lervo write the work-ledger folder of ${item.path}`
        : "Keep a fold that fits",
      inspectCommand: "lervo application attention --json",
    };
  }
  if (item.kind === "turns_wait_for_memory")
    return {
      actor: "room resident",
      consequence: null,
      waitingSince: item.since,
      recommendation: "Start them one after another once memory is no longer critical",
      inspectCommand: "lervo application attention --json",
    };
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
  if (item.reason === "conversation_closed")
    return {
      actor: "owner",
      consequence: "owner_decision",
      waitingSince: item.since,
      recommendation: "Tell an agent in an open conversation to take it over, or drop it",
      inspectCommand: "lervo application attention --json",
    };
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
