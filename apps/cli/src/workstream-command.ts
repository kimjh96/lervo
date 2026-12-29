import { resolve } from "node:path";
import { parseArgs } from "node:util";

import { openProjectStorage } from "@lervo/project-storage";
import {
  applyWorkstreamStartPlan,
  applyWorkstreamUpdatePlan,
  createWorkstreamRevisionPlan,
  createWorkstreamStartPlan,
  defaultWorkstreamFreshnessPolicy,
  formatWorkstreamContext,
  loadRepositoryKnowledgePolicy,
  WorkstreamBindingsBusyError,
  workstreamFreshnessPolicy,
  type WorkstreamBookkeeping,
} from "@lervo/repository-knowledge";

import { CommandFailure, CommandUsageError, writeCommandError } from "./command-error-output.js";
import type { CliIo } from "./types.js";
import {
  parseWorkstreamActor,
  parseWorkstreamApplyMode,
  readWorkstreamChange,
  readWorkstreamDocument,
  workstreamWriteOptionSpec,
  type WorkstreamApplyMode,
} from "./workstream-command-input.js";
import { workstreamSnapshotRecorder } from "./workstream-recording.js";
import { observeRepositoryHead, observeWorkstreamFreshness } from "./workstream-repository-head.js";
import { bindCheckedOutBranch } from "./workstream-branch-selection.js";
import { checkoutConversationId } from "./workstream-conversation-scope.js";
import { explainMissingWorkstream } from "./workstream-missing-explanation.js";
import { recordedCurrentWorkstream } from "./workstream-first-history.js";
import { resolveCommandRoots } from "./terminal-roots.js";

const currentUsage = "  lervo workstream current [--root <path>] [--context|--json]";
const startUsage =
  "  lervo workstream start (--from <json-path>|--stdin) [--actor <user|agent>] [--provider <codex|claude>] [--root <path>] [--apply <plan-id>|--apply-now] [--json]";
const updateUsage =
  "  lervo workstream update (--patch <json>|--stdin-patch|--from <json-path>|--stdin) [--actor <user|agent>] [--provider <codex|claude>] [--root <path>] [--apply <plan-id>|--apply-now] [--json]";

export const workstreamUsage = [currentUsage, startUsage, updateUsage].join("\n");

/** ADR-0694: the Hub copies of a workstream are retired; the local workstream is the only one. */
const RETIRED_HUB_SUBCOMMANDS =
  "lervo workstream sync and reconcile copied workstreams through the Hub, which is retired (ADR-0694). The local workstream is the only one; read it with lervo workstream current.";

const applyDetails = `Workstream notes are retired (ADR-0866): a draft or patch that supplies notes or
appendNotes is refused, so record a fact on its work record or in a document.
Without --apply or --apply-now the command only plans and changes nothing. --apply <plan-id> applies
the exact plan the same input reproduces; --apply-now plans and applies that plan in one call.`;

const startDetails = `
A start draft is a JSON object with schemaVersion 1, status, title, objective, nextActions, blockers,
and references (each { path, label }); pendingDecisions and pendingApprovals are optional.
The service sets workstreamId, revision 1, origin, updatedAt, and the observed repository HEAD; a
draft that supplies workstreamId, revision, or origin is refused, and caller values for updatedAt and
repositoryHead are ignored. A refused draft names the first field that failed.
${applyDetails}`;

const updateDetails = `
The service sets revision (current + 1), updatedAt, and the observed repository HEAD, and carries
schemaVersion, workstreamId, and origin. Caller values for updatedAt and repositoryHead are ignored;
a supplied revision must equal current + 1. ${applyDetails}`;

/** Names where notes an older revision still carried remain, once, on the revision that leaves them. */
function retiredNotesLine(plan: {
  retiredNoteCount: number;
  snapshot: { revision: number } | null;
}): string {
  if (plan.retiredNoteCount === 0 || plan.snapshot === null) return "";
  return `notes left in revision ${plan.snapshot.revision - 1}: ${plan.retiredNoteCount} (retired by ADR-0866; its snapshot artifact keeps them)\n`;
}

const subcommandHelp = {
  current: `Usage:\n${currentUsage}\n`,
  start: `Usage:\n${startUsage}\n${startDetails}\n`,
  update: `Usage:\n${updateUsage}\n${updateDetails}
--patch and --stdin-patch take an RFC 7386 JSON merge patch over the current snapshot: objects
merge, arrays replace, and null deletes.\n`,
} as const;

function wantsHelp(args: string[]): boolean {
  return args.includes("--help") || args.includes("-h");
}

async function bookkeepingNow(root: string): Promise<WorkstreamBookkeeping> {
  const now = new Date();
  return { recordedAt: now.toISOString(), repositoryHead: await observeRepositoryHead(root, now) };
}

function printablePlan<T extends { operations: Array<{ content?: unknown }> }>(plan: T) {
  return {
    ...plan,
    operations: plan.operations.map(({ content: _content, ...operation }) => operation),
  };
}

function blockedText(
  operation: string,
  blockers: Array<{ code: string; message: string }>,
): string {
  return `Workstream ${operation} is blocked.\n${blockers.map((item) => `  [${item.code}] ${item.message}`).join("\n")}\n`;
}

/**
 * The started workstream is recorded, so the remedy never starts another: the next selection here
 * binds the projection the start left, which no other binding names.
 */
function startBindingBlocked(workstreamId: string): CommandFailure {
  return new CommandFailure(
    "workstream_binding_busy",
    `Workstream ${workstreamId} started, but another Lervo process held the workstream bindings lock, so this branch is not bound to it yet. Run \`lervo workstream current\` in this checkout once that process finishes; it binds the branch to this workstream. Do not run \`lervo workstream start\` again: it would start a second workstream.`,
    { workstreamId },
  );
}

function requireMatchingPlan(mode: WorkstreamApplyMode, planId: string, operation: string): void {
  if (mode.kind === "apply" && mode.planId !== planId)
    throw new CommandFailure(
      "workstream_plan_changed",
      `The requested plan ID does not match the current workstream ${operation} plan.`,
    );
}

async function runCurrent(args: string[], io: CliIo): Promise<number> {
  const parsed = parseArgs({
    args,
    strict: true,
    allowPositionals: false,
    options: { root: { type: "string" }, context: { type: "boolean" }, json: { type: "boolean" } },
  });
  if (parsed.values.context && parsed.values.json)
    throw new CommandUsageError("Choose either --context or --json.");
  // A linked worktree's workstream lives in its registered repository, bound to its branch.
  const roots = await resolveCommandRoots(resolve(io.cwd, parsed.values.root ?? "."));
  const root = roots.executionRoot;
  const storage = await openProjectStorage(roots.evidenceRoot);
  let snapshot;
  try {
    snapshot = await recordedCurrentWorkstream(storage, root);
  } finally {
    await storage.close();
  }
  if (snapshot === null) {
    io.stdout(
      parsed.values.json
        ? `${JSON.stringify({ schemaVersion: 1, status: "absent", repositoryRoot: root, workstream: null }, null, 2)}\n`
        : "No current Lervo workstream exists.\n",
    );
    return 0;
  }
  const freshness = await observeWorkstreamFreshness({
    root,
    snapshot,
    policy: await loadRepositoryKnowledgePolicy(root).then(
      workstreamFreshnessPolicy,
      () => defaultWorkstreamFreshnessPolicy,
    ),
    observedAt: new Date(),
  });
  io.stdout(
    parsed.values.json
      ? `${JSON.stringify({ schemaVersion: 1, status: "current", repositoryRoot: root, workstream: snapshot, freshness }, null, 2)}\n`
      : `${formatWorkstreamContext(snapshot, freshness)}\n`,
  );
  return 0;
}

async function runStart(args: string[], io: CliIo): Promise<number> {
  const parsed = parseArgs({
    args,
    strict: true,
    allowPositionals: false,
    options: workstreamWriteOptionSpec,
  });
  const actor = parseWorkstreamActor(parsed.values);
  const mode = parseWorkstreamApplyMode(parsed.values);
  const draft = await readWorkstreamDocument(parsed.values, io);
  const roots = await resolveCommandRoots(resolve(io.cwd, parsed.values.root ?? "."));
  const root = roots.executionRoot;
  const storage = await openProjectStorage(roots.evidenceRoot);
  try {
    await recordedCurrentWorkstream(storage, root);
    const plan = await createWorkstreamStartPlan({
      repositoryRoot: root,
      projectId: storage.manifest.projectId,
      draft,
      bookkeeping: await bookkeepingNow(root),
    });
    if (mode.kind === "plan_only" || plan.status === "blocked") {
      io.stdout(
        parsed.values.json
          ? `${JSON.stringify(printablePlan(plan), null, 2)}\n`
          : plan.status === "blocked"
            ? blockedText("start", plan.blockers)
            : `Workstream start plan created.\nplan: ${plan.planId}\nworkstream: ${plan.snapshot?.workstreamId}\nrevision: 1\nNo state or event has been changed. Apply with --apply ${plan.planId}, or plan and apply in one call with --apply-now.\n`,
      );
      return plan.status === "ready" ? 0 : 1;
    }
    requireMatchingPlan(mode, plan.planId, "start");
    const receipt = await applyWorkstreamStartPlan({
      plan,
      now: new Date(),
      actor: actor.kind,
      recordApplied: workstreamSnapshotRecorder({ storage, actor, operation: "start" }),
    });
    // The new workstream continues on this branch, or across a conversation worktree's branches;
    // other checkouts keep their own selection.
    await bindCheckedOutBranch(
      root,
      receipt.workstreamId,
      roots.evidenceRoot,
      await checkoutConversationId(roots.evidenceRoot, root),
    ).catch((error: unknown) => {
      if (error instanceof WorkstreamBindingsBusyError)
        throw startBindingBlocked(receipt.workstreamId);
      throw error;
    });
    io.stdout(
      parsed.values.json
        ? `${JSON.stringify(receipt, null, 2)}\n`
        : `Workstream started.\nplan: ${receipt.planId}\nworkstream: ${receipt.workstreamId}\nrevision: 1\nstatus: ${receipt.status}\n`,
    );
    return 0;
  } finally {
    await storage.close();
  }
}

async function runUpdate(args: string[], io: CliIo): Promise<number> {
  const parsed = parseArgs({
    args,
    strict: true,
    allowPositionals: false,
    options: {
      ...workstreamWriteOptionSpec,
      patch: { type: "string" },
      "stdin-patch": { type: "boolean" },
    },
  });
  const actor = parseWorkstreamActor(parsed.values);
  const mode = parseWorkstreamApplyMode(parsed.values);
  const change = await readWorkstreamChange(parsed.values, io);
  const roots = await resolveCommandRoots(resolve(io.cwd, parsed.values.root ?? "."));
  const root = roots.executionRoot;
  const storage = await openProjectStorage(roots.evidenceRoot);
  try {
    await recordedCurrentWorkstream(storage, root);
    const plan = await explainMissingWorkstream(
      await createWorkstreamRevisionPlan({
        repositoryRoot: root,
        projectId: storage.manifest.projectId,
        change,
        bookkeeping: await bookkeepingNow(root),
      }),
      { checkoutRoot: root, repositoryRoot: roots.evidenceRoot },
    );
    if (mode.kind === "plan_only" || plan.status === "blocked") {
      io.stdout(
        parsed.values.json
          ? `${JSON.stringify(printablePlan(plan), null, 2)}\n`
          : plan.status === "blocked"
            ? blockedText("update", plan.blockers)
            : `Workstream update plan created.\nplan: ${plan.planId}\nworkstream: ${plan.snapshot?.workstreamId}\nrevision: ${plan.snapshot?.revision}\n${retiredNotesLine(plan)}No state or event has been changed. Apply with --apply ${plan.planId}, or plan and apply in one call with --apply-now.\n`,
      );
      return plan.status === "ready" ? 0 : 1;
    }
    requireMatchingPlan(mode, plan.planId, "update");
    const receipt = await applyWorkstreamUpdatePlan({
      plan,
      now: new Date(),
      actor: actor.kind,
      recordApplied: workstreamSnapshotRecorder({ storage, actor, operation: "update" }),
    });
    io.stdout(
      parsed.values.json
        ? `${JSON.stringify(receipt, null, 2)}\n`
        : `Workstream updated.\nplan: ${receipt.planId}\nworkstream: ${receipt.workstreamId}\nrevision: ${receipt.revision}\nstatus: ${receipt.status}\n${retiredNotesLine(plan)}`,
    );
    return 0;
  } finally {
    await storage.close();
  }
}

export async function runWorkstreamCommand(args: string[], io: CliIo): Promise<number> {
  const subcommand = args[0];
  if (subcommand === "--help" || subcommand === "-h") {
    io.stdout(`Usage:\n${workstreamUsage}\n`);
    return 0;
  }
  try {
    if (subcommand === undefined) throw new CommandUsageError("Specify a workstream action.");
    if (subcommand === "sync" || subcommand === "reconcile")
      throw new CommandUsageError(RETIRED_HUB_SUBCOMMANDS);
    if (
      (subcommand === "current" || subcommand === "start" || subcommand === "update") &&
      wantsHelp(args.slice(1))
    ) {
      io.stdout(subcommandHelp[subcommand]);
      return 0;
    }
    if (subcommand === "current") return await runCurrent(args.slice(1), io);
    if (subcommand === "start") return await runStart(args.slice(1), io);
    if (subcommand === "update") return await runUpdate(args.slice(1), io);
    throw new CommandUsageError("Specify a supported workstream subcommand.");
  } catch (error) {
    writeCommandError(io, error, { usage: workstreamUsage });
    return 1;
  }
}
