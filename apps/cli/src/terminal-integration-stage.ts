import { randomUUID } from "node:crypto";
import { resolve } from "node:path";

import {
  applyTerminalIntegrationPlan,
  createTerminalIntegrationPlan,
  inspectTerminalIntegration,
  newerSavesSentence,
  withNewerSaves,
  type TerminalIntegrationPlan,
  type TerminalRuntimeAsset,
  type TerminalIntegrationReceipt,
} from "@lervo/repository-knowledge";
import { openProjectStorage } from "@lervo/project-storage";

import { CommandFailure } from "./command-error-output.js";
import {
  effectBackupKeptUntil,
  effectBackupUndoCommand,
  sealEffectBackup,
  takeEffectBackup,
  type EffectBackup,
} from "./effect-backup.js";
import { undoFailedEffect } from "./effect-backup-undo.js";
import { noticeEffect } from "./effect-notice.js";
import { TERMINAL_HOOK_STUB } from "./terminal-hook-stub.js";
import { backupNotSealed, type UnfinishedTerminalStep } from "./terminal-integration-unfinished.js";
import { rememberTerminalWorkerEntry } from "./terminal-worker-entry.js";

export interface PreparedTerminalIntegration {
  plan: TerminalIntegrationPlan;
  runtimeContent: string;
  runtimeAssets: TerminalRuntimeAsset[];
}

function latestTerminalIntegrationApplicationEventId(
  storage: Awaited<ReturnType<typeof openProjectStorage>>,
): string | null {
  let afterSeq = 0;
  let latest: string | null = null;
  while (true) {
    const events = storage.events.list({ afterSeq, limit: 1000 });
    if (events.length === 0) return latest;
    for (const event of events) {
      afterSeq = event.seq;
      if (event.type === "terminal.integration.applied") latest = event.eventId;
    }
    if (events.length < 1000) return latest;
  }
}

/**
 * Plans provider hook and tracked launcher reconciliation for one repository. The tracked launcher
 * is the contract-stable stub (ADR-0708), so a Lervo release alone plans no change.
 */
export async function planTerminalIntegrationStage(
  repositoryRoot: string,
): Promise<PreparedTerminalIntegration> {
  const runtimeContent = TERMINAL_HOOK_STUB;
  const runtimeAssets: TerminalRuntimeAsset[] = [];
  const historyStorage = await openProjectStorage(repositoryRoot);
  let priorApplicationEventId: string | null;
  try {
    priorApplicationEventId = latestTerminalIntegrationApplicationEventId(historyStorage);
  } finally {
    await historyStorage.close();
  }
  return {
    plan: await createTerminalIntegrationPlan(
      repositoryRoot,
      runtimeContent,
      priorApplicationEventId,
      runtimeAssets,
    ),
    runtimeContent,
    runtimeAssets,
  };
}

export interface TerminalIntegrationApplication {
  receipt: TerminalIntegrationReceipt;
  /** The backup of the provider hook files, or null when only the generated runtime changed. */
  backupId: string | null;
  /**
   * ADR-0708: the paths the apply changed. They stay in the working tree for whoever ran the
   * command to commit; Lervo commits nothing on its own.
   */
  changedPaths: string[];
  /** Steps after the verified write that failed; the write stands. */
  unfinished: UnfinishedTerminalStep[];
}

/** The provider hook files a plan writes. */
const hookTargets = (plan: TerminalIntegrationPlan) =>
  plan.targets.filter((target) => target.action === "create" || target.action === "update");

const hookPaths = (plan: TerminalIntegrationPlan) => hookTargets(plan).map((target) => target.path);

/** Why the applied integration is not current, or null when it verifies. */
export type TerminalIntegrationVerifier = (repositoryRoot: string) => Promise<string | null>;

const verifyTerminalIntegration: TerminalIntegrationVerifier = async (repositoryRoot) => {
  const inspection = await inspectTerminalIntegration(repositoryRoot);
  return inspection.status === "current"
    ? null
    : `the integration is ${inspection.status}${
        inspection.blockers.length === 0
          ? ""
          : ` (${inspection.blockers.map((item) => `${item.provider} ${item.code}`).join(", ")})`
      }`;
};

/** The failure of an apply whose files could not be put back: both causes, and the way back. */
function undoFailure(input: {
  repositoryRoot: string;
  plan: TerminalIntegrationPlan;
  backup: EffectBackup;
  error: unknown;
  undoError: unknown;
}): CommandFailure {
  const { plan, backup, error, undoError } = input;
  const said = (value: unknown) => (value instanceof Error ? value.message : String(value));
  const undo = effectBackupUndoCommand(backup.backupId, input.repositoryRoot);
  return new CommandFailure(
    "terminal_integration_undo_failed",
    `The terminal integration failed (${said(error)}), and Lervo could not put the provider hook files back (${said(undoError)}). These files may hold the Lervo hooks: ${hookPaths(plan).join(", ")}. Undo: ${undo}`,
    { planId: plan.planId, backupId: backup.backupId },
    { cause: new AggregateError([error, undoError]) },
  );
}

/**
 * Applies an exact terminal integration plan and records its canonical event (ADR-0561). Provider
 * hook files are backed up first; after the apply the integration must inspect as current, or the
 * files are put back and the apply fails; a save made meanwhile stays. Nothing waits for an owner approval, and nothing is
 * committed: the change stays in the working tree for whoever ran the command (ADR-0708).
 */
export async function applyTerminalIntegrationStage(input: {
  repositoryRoot: string;
  prepared: PreparedTerminalIntegration;
  now: Date;
  verify?: TerminalIntegrationVerifier;
  /** Test seam: interrupts the durable apply at a checkpoint, as a crash would. */
  failureInjector?: Parameters<typeof applyTerminalIntegrationPlan>[0]["failureInjector"];
}): Promise<TerminalIntegrationApplication> {
  const { plan, runtimeContent, runtimeAssets } = input.prepared;
  const hookWrites = new Map(
    hookTargets(plan).map((target) => [
      resolve(plan.repositoryRoot, target.path),
      target.afterHash,
    ]),
  );
  const storage = await openProjectStorage(input.repositoryRoot);
  try {
    if (latestTerminalIntegrationApplicationEventId(storage) !== plan.priorApplicationEventId)
      throw new Error("Terminal integration application history changed after planning.");
    if (
      storage.events
        .list()
        .some(
          (event) =>
            event.type === "terminal.integration.applied" && event.payload.planId === plan.planId,
        )
    )
      throw new Error("The same terminal integration plan was already applied.");
    const backup: EffectBackup | null =
      hookWrites.size === 0
        ? null
        : await takeEffectBackup({
            repositoryRoot: input.repositoryRoot,
            effect: "terminal_integration",
            reason: `Terminal integration plan ${plan.planId} updates the provider hook files.`,
            files: [...hookWrites.keys()],
            writes: hookWrites,
            now: input.now,
          });
    const identity = randomUUID().replaceAll("-", "");
    // ADR-0561: an apply that throws part-way leaves no merged hook file behind.
    const undo = async (error: unknown) =>
      backup === null
        ? []
        : undoFailedEffect(input.repositoryRoot, backup).catch((undoError: unknown) => {
            throw undoFailure({
              repositoryRoot: input.repositoryRoot,
              plan,
              backup,
              error,
              undoError,
            });
          });
    const undoAndRethrow = async (error: unknown): Promise<never> => {
      throw withNewerSaves(error, await undo(error));
    };
    const receipt = await applyTerminalIntegrationPlan({
      plan,
      runtimeContent,
      runtimeAssets,
      now: input.now,
      ...(input.failureInjector === undefined ? {} : { failureInjector: input.failureInjector }),
      recordApplied: (applied) => {
        storage.events.append({
          eventId: `evt_${identity}`,
          projectId: plan.projectId,
          runId: `run_${identity}`,
          sessionId: `ses_${identity}`,
          type: "terminal.integration.applied",
          occurredAt: applied.appliedAt,
          actor: { kind: "system" },
          schemaVersion: 1,
          policyVersion: plan.approvalHash ?? plan.runtime.afterHash,
          payload: {
            operation: applied.operation,
            planId: applied.planId,
            contractId: applied.contractId,
            providers: plan.providers,
            targetPathDigests: applied.targetDigests.map((item) => item.pathDigest),
            targetAfterHashes: applied.targetDigests.map((item) => item.afterHash),
            runtimePathDigest: applied.runtimePathDigest,
            runtimeAfterHash: applied.runtimeAfterHash,
            approvalHash: applied.approvalHash,
            appliedAt: applied.appliedAt,
          },
        });
      },
    }).catch(undoAndRethrow);
    const problem = await (input.verify ?? verifyTerminalIntegration)(input.repositoryRoot).catch(
      undoAndRethrow,
    );
    if (problem !== null) {
      const unverified = `The applied terminal integration did not verify: ${problem}.`;
      const newer = await undo(unverified);
      throw new CommandFailure(
        "terminal_integration_verification_failed",
        `${unverified} ${
          backup === null
            ? "No provider hook file was changed."
            : `The provider hook files were restored from their backup.${newerSavesSentence(newer)}`
        }`,
        { planId: plan.planId },
      );
    }
    const unfinished: UnfinishedTerminalStep[] = [];
    if (backup !== null) {
      await sealEffectBackup(input.repositoryRoot, backup).catch((error: unknown) => {
        unfinished.push(backupNotSealed(backup.backupId, error));
      });
      await noticeEffect({
        repositoryRoot: input.repositoryRoot,
        effect: "terminal_integration",
        subject: backup.backupId,
        targets: hookPaths(plan),
        reason: `merged the Lervo hooks of plan ${plan.planId} into the provider hook files; the backup is kept until ${effectBackupKeptUntil(input.now)}`,
        reviewers: ["post-apply verification"],
        verdict: "verified",
        undo: effectBackupUndoCommand(backup.backupId, input.repositoryRoot),
        now: input.now,
      });
    }
    await rememberTerminalWorkerEntry(input.repositoryRoot, process.env.LERVO_CLI_ENTRY);
    return {
      receipt,
      backupId: backup?.backupId ?? null,
      changedPaths: plan.operations.map((operation) => operation.path),
      unfinished,
    };
  } finally {
    await storage.close();
  }
}
