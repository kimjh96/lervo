import { applyNodeRuntimeRetention } from "./node-runtime-retention.js";
import { rememberTerminalWorkerEntry } from "./terminal-worker-entry.js";
import { applyCapabilityMigration, createCapabilityMigrationPlan } from "@lervo/capabilities";
import { applyWorkforceRoleBindingMigration } from "@lervo/agent-workforce";

import type { KnowledgeMaterializationSettlement } from "@lervo/repository-knowledge";

import { applyEventWriterStage } from "./event-writer-activation-stage.js";
import {
  applyEventWriterBackupRetention,
  type EventWriterBackupRetentionOutcome,
} from "./event-writer-backup-retention.js";
import { applyUpgradeKnowledge } from "./upgrade-knowledge-apply.js";
import { UNDO_KNOWLEDGE_UPKEEP } from "./default-host-policy-adoption.js";
import { applyKnowledgeUpkeepStage } from "./upgrade-knowledge-upkeep-stage.js";
import { applyKnowledgeStoreStep } from "./upgrade-knowledge-store-stage.js";
import { pendingStages } from "./upgrade-pending-stages.js";
import type { UpgradeActor } from "./upgrade-actor.js";
import { noticeEffect } from "./effect-notice.js";
import { applyHostResidentService, inspectHostResidentService } from "./knowledge-host-service.js";
import {
  applyRepositoryReplicaService,
  inspectRepositoryReplicaService,
} from "./repository-replica-service.js";
import type { UpgradeReceipt } from "./upgrade-format.js";
import type { UpgradeHost } from "./upgrade-host.js";
import { applyRegisteredNodeUpgrade, inspectRegisteredNodeUpgrade } from "./upgrade-node.js";
import {
  createRepositoryUpgradePlan,
  holdFailedBackupRetention,
  knowledgeStageRefusedByMarker,
  type RepositoryUpgradePlan,
} from "./upgrade-plan.js";
import type { UpgradeResidentExclusion } from "./upgrade-resident-exclusion.js";
import { applyTerminalStages } from "./upgrade-terminal-apply.js";
import { inspectWorkforce, lintKnowledge } from "./upgrade-stage-inspection.js";
import { knowledgeLintSkipReason, type UpgradeStageName } from "./upgrade-stage-policy.js";
import type { UpgradeStageClock } from "./upgrade-stage-timing.js";
import type { CliServices } from "./types.js";
import { mutateWorkforceState } from "./workforce-mutation.js";
import { applyWorkforceUpkeep } from "./upgrade-workforce-upkeep.js";
import { applyWorkLedgerFoldStep } from "./upgrade-work-ledger-stage.js";

// The receipt's view of the plan recreated last; ADR-0561: under a hold only host stages applied.
const finalPlanFields = (final: RepositoryUpgradePlan) => ({
  nextPlanId: final.status === "current" ? null : final.planId,
  pending: pendingStages(final),
  hold: final.hold,
});

/**
 * ADR-0651 and ADR-0534: the retention stages run last, after every stage that could write a new
 * backup or runtime, and each removes only what a fresh plan still names. A failed backup removal
 * is skipped and held as Lervo debt; it never fails the upgrade or stops runtime retention.
 */
async function applyRetentionStages(
  approved: RepositoryUpgradePlan,
  host: UpgradeHost,
  run: {
    confirmExclusion: (nextStage: UpgradeStageName | null) => Promise<void>;
    clock: UpgradeStageClock;
    appliedStages: string[];
    skippedStages: UpgradeReceipt["skippedStages"];
  },
): Promise<EventWriterBackupRetentionOutcome | null> {
  const { confirmExclusion, clock, appliedStages } = run;
  await confirmExclusion("event_writer_backup_retention");
  const backups = await applyEventWriterBackupRetention(
    approved.repositoryRoot,
    approved.stages.eventWriterBackupRetention,
  );
  if (backups.removed.length) appliedStages.push("event_writer_backup_retention");
  if (backups.failure !== undefined)
    run.skippedStages.push({
      stage: "event_writer_backup_retention",
      reason: backups.failure.code,
    });
  clock.lap("event_writer_backup_retention");
  await confirmExclusion("runtime_retention");
  if (await applyNodeRuntimeRetention(approved.stages.runtimeRetention, host.runtimeRetention))
    appliedStages.push("runtime_retention");
  // A holder that still holds was never replaced, so every stage ran under the exclusion.
  await confirmExclusion(null);
  clock.lap("runtime_retention");
  return backups.removed.length || backups.failure !== undefined ? backups : null;
}

/**
 * The stages over the repository's stores, after knowledge and the Node stage: the event writer,
 * the knowledge store step, and the work ledger fold the installed code keeps (pli_d5b8519c).
 */
async function applyStoreStages(
  approved: RepositoryUpgradePlan,
  host: UpgradeHost,
  run: {
    held: boolean;
    confirmExclusion: (nextStage: UpgradeStageName) => Promise<void>;
    clock: UpgradeStageClock;
    receipt: Pick<UpgradeReceipt, "appliedStages" | "skippedStages" | "notices">;
  },
): Promise<void> {
  const { confirmExclusion, clock } = run;
  const { appliedStages, skippedStages, notices } = run.receipt;
  const root = approved.repositoryRoot;
  // The event writer stage re-observes the hook reader and the Node and Hub readers itself, so a
  // stage deferred behind them applies once they are current and is skipped otherwise.
  const eventWriter = approved.stages.eventWriter;
  if (eventWriter.disposition === "safe_apply" || eventWriter.disposition === "deferred") {
    await confirmExclusion("event_writer");
    const outcome = await applyEventWriterStage(root, eventWriter, host.eventWriter);
    if (outcome.status === "activated") appliedStages.push("event_writer");
    else if (outcome.status === "skipped")
      skippedStages.push({
        stage: "event_writer",
        reason: outcome.stage.blockers[0]?.code ?? outcome.stage.reason,
      });
  }
  clock.lap("event_writer");
  await applyKnowledgeStoreStep(approved, {
    confirmExclusion,
    appliedStages,
    skippedStages,
    notices,
  });
  clock.lap("knowledge_store");
  // Before the host services restart, so a resident the new release starts reads on from the fold.
  if (!run.held) await applyWorkLedgerFoldStep(root, { appliedStages, skippedStages });
  clock.lap("work_ledger_fold");
}

/**
 * ADR-0939: adopts the default continuity policy on a host with projects and no policy file, or
 * tells the start of one that an earlier run adopted and was cut before telling.
 */
async function applyKnowledgeUpkeep(
  approved: RepositoryUpgradePlan,
  confirmExclusion: (nextStage: UpgradeStageName) => Promise<void>,
  receipt: Pick<UpgradeReceipt, "appliedStages" | "skippedStages" | "notices">,
): Promise<void> {
  await confirmExclusion("knowledge_upkeep");
  const { applied, reason } = await applyKnowledgeUpkeepStage(approved.repositoryRoot);
  if (!applied) {
    receipt.skippedStages.push({ stage: "knowledge_upkeep", reason });
    return;
  }
  receipt.appliedStages.push("knowledge_upkeep");
  receipt.notices.push({
    stage: "knowledge_upkeep",
    summary:
      reason === "continuity_start_untold"
        ? "An earlier run started background knowledge upkeep for every project on this host and stopped before it said so."
        : "Started background knowledge upkeep for every project on this host, which had projects and no knowledge policy.",
    undo: `${UNDO_KNOWLEDGE_UPKEEP}.`,
  });
}

/** The host's knowledge policy, then its resident and replica services, after every repository stage (ADR-0483). */
async function applyHostServiceStages(
  approved: RepositoryUpgradePlan,
  host: UpgradeHost,
  run: {
    confirmExclusion: (nextStage: UpgradeStageName) => Promise<void>;
    clock: UpgradeStageClock;
    receipt: Pick<UpgradeReceipt, "appliedStages" | "skippedStages" | "notices">;
  },
): Promise<void> {
  const { confirmExclusion, clock } = run;
  const { appliedStages } = run.receipt;
  // A policy that appeared since the plan enrolls projects the approved host stage did not count.
  const policyWasMissing = approved.stages.knowledgeUpkeep.disposition === "safe_apply";
  if (policyWasMissing) await applyKnowledgeUpkeep(approved, confirmExclusion, run.receipt);
  clock.lap("knowledge_upkeep");
  const hostStage = policyWasMissing
    ? await inspectHostResidentService(host.hostService)
    : approved.stages.hostService;
  if (hostStage.disposition === "safe_apply") {
    await confirmExclusion("host_service");
    const service = await applyHostResidentService(hostStage, host.hostService);
    if (service !== null) appliedStages.push("host_service");
  }
  clock.lap("host_service");
  // A stage deferred behind the Node stage is re-observed, because an activated Node already
  // moved `current`; an approved stage is applied against its exact plan.
  const replicaStage =
    approved.stages.replicaService.disposition === "deferred"
      ? await inspectRepositoryReplicaService(host.replicaService)
      : approved.stages.replicaService;
  if (replicaStage.disposition === "safe_apply") {
    await confirmExclusion("replica_service");
    if ((await applyRepositoryReplicaService(replicaStage, host.replicaService)) !== null)
      appliedStages.push("replica_service");
  }
  clock.lap("replica_service");
}

/**
 * ADR-0561: the workforce and Node stages have no commit or backup of their own, so their notices
 * join the effect notice journal; the other stages record theirs where they apply.
 */
async function journalUnrecordedNotices(
  approved: RepositoryUpgradePlan,
  notices: UpgradeReceipt["notices"],
): Promise<void> {
  for (const [index, notice] of notices.entries())
    if (notice.stage === "workforce" || notice.stage === "node")
      await noticeEffect({
        repositoryRoot: approved.repositoryRoot,
        effect: notice.stage === "node" ? "node_service_upgrade" : "workforce_role_refresh",
        subject: `${approved.planId}:${index}`,
        targets: [approved.planId],
        reason: notice.summary,
        reviewers: [notice.stage === "node" ? "Node readiness check" : "role contract validation"],
        verdict: "verified",
        undo: notice.undo,
      });
}

/**
 * Applies the plan recreated inside the exclusive window, stage by stage in the published order
 * (ADR-0561). Each stage plans again and compares before it writes, so a stale stage refuses
 * instead of applying. Reviewed knowledge plans are cross-checked first, provider hook files and
 * service definitions are backed up and verified, and every undo is reported. Every knowledge step
 * runs through the command's materialization settlement, so background knowledge work that starts
 * between stages delays the upgrade instead of failing it. ADR-0577: every stage that changes the
 * repository or a service first confirms the resident exclusion.
 */
export async function applyRepositoryUpgrade(
  approved: RepositoryUpgradePlan,
  materialization: KnowledgeMaterializationSettlement,
  host: UpgradeHost,
  exclusion: UpgradeResidentExclusion,
  clock: UpgradeStageClock,
  services: Partial<Pick<CliServices, "crossCheckPlan">> = {},
  actor: UpgradeActor = "foreground",
): Promise<UpgradeReceipt> {
  const root = approved.repositoryRoot;
  const appliedStages: string[] = [];
  const skippedStages: UpgradeReceipt["skippedStages"] = [];
  const notices: UpgradeReceipt["notices"] = [];
  const receipt = { appliedStages, skippedStages, notices };
  const confirmExclusion = (nextStage: UpgradeStageName | "terminal_worker_entry" | null) =>
    exclusion.assertHeld({ nextStage, appliedStages });
  await confirmExclusion("terminal_worker_entry");
  await rememberTerminalWorkerEntry(root, process.env.LERVO_CLI_ENTRY);

  if (approved.stages.capabilities.disposition === "safe_apply") {
    const capabilityPlan = await createCapabilityMigrationPlan(root);
    if (capabilityPlan.planId !== approved.stages.capabilities.planId)
      throw new Error("The capability migration plan changed before apply.");
    await confirmExclusion("capabilities");
    await applyCapabilityMigration(capabilityPlan);
    appliedStages.push("capabilities");
  }
  clock.lap("capabilities");

  // ADR-0561: a held repository applies no stage that changes it; its plan shows them as debt.
  const held = approved.hold !== null;
  const workforce = held ? null : await inspectWorkforce(root);
  if (workforce?.disposition === "blocked")
    skippedStages.push({ stage: "workforce", reason: workforce.reason });
  else if (workforce?.disposition === "safe_apply") {
    await confirmExclusion("workforce");
    const migrated = await mutateWorkforceState(root, (recordEvent) =>
      applyWorkforceRoleBindingMigration({
        repositoryRoot: root,
        planId: workforce.planId!,
        recordEvent,
      }),
    );
    if (migrated.migratedAgentCount + migrated.migratedAssignmentCount > 0) {
      appliedStages.push("workforce_role_bindings");
      if (workforce.repositoryRoleRefreshes.length > 0)
        notices.push({
          stage: "workforce",
          summary: `Refreshed bindings to the current repository roles ${workforce.repositoryRoleRefreshes
            .map((item) => `${item.roleId}@${item.roleVersion}`)
            .join(", ")}; each binding-change event records the previous binding.`,
          undo: "Revert the role source in .lervo/roles with Git, then run lervo upgrade --apply.",
        });
    }
  }
  // ADR-0643 origins, and the end of what conversations whose worktree vanished still hold.
  if (!held && workforce?.disposition !== "blocked") {
    await confirmExclusion("workforce");
    await applyWorkforceUpkeep(root, { appliedStages, skippedStages });
  }
  clock.lap("workforce");

  await applyTerminalStages(approved, {
    held,
    confirmExclusion,
    clock,
    receipt,
  });

  const knowledgeOutcome = await applyUpgradeKnowledge({
    held,
    planned: approved.stages.knowledge,
    repositoryRoot: root,
    maximumStages: approved.policy.maximumKnowledgeStages,
    materialization,
    services,
    actor,
    confirmExclusion: () => confirmExclusion("knowledge"),
    lap: () => clock.lap("knowledge"),
  });
  const knowledge = knowledgeOutcome.lastStage;
  appliedStages.push(...knowledgeOutcome.appliedStages);
  skippedStages.push(...knowledgeOutcome.skippedStages);
  notices.push(...knowledgeOutcome.notices);

  // ADR-0546: the Node stage is ordered after knowledge without depending on it, and lint reports
  // a blocked knowledge stage instead of being skipped.
  const node = held
    ? null
    : await inspectRegisteredNodeUpgrade(
        root,
        approved.projectId,
        approved.cli.version,
        host.describeNodeLauncher,
      );
  clock.lap("node_inspection");
  if (node !== null && node.stage.disposition === "safe_apply") {
    // The service definition is backed up, applied as a transaction, verified ready, and rolled
    // back on failure inside the guarded Node transition (ADR-0561).
    await confirmExclusion("node");
    const onboarding = await applyRegisteredNodeUpgrade(node, host.describeNodeLauncher);
    clock.lapNode(onboarding?.timing);
    appliedStages.push("repository_node");
    notices.push({
      stage: "node",
      summary: `Moved the repository Node to ${approved.cli.version} after it verified ready; a failed readiness check would have restored the previous service definition.`,
      undo: "Activate the previous Lervo CLI, whose runtime stays pinned, and run lervo upgrade --apply.",
    });
  }
  const lintSkip = knowledgeLintSkipReason(appliedStages, knowledge);
  if (lintSkip !== null) skippedStages.push({ stage: "knowledge_lint", reason: lintSkip });
  const lint: UpgradeReceipt["knowledgeLint"] =
    lintSkip === null ? await materialization.run(() => lintKnowledge(root)) : null;
  clock.lap("knowledge_lint");

  await applyStoreStages(approved, host, { held, confirmExclusion, clock, receipt });

  await applyHostServiceStages(approved, host, { confirmExclusion, clock, receipt });

  const backups = await applyRetentionStages(approved, host, {
    confirmExclusion,
    clock,
    appliedStages,
    skippedStages,
  });

  await journalUnrecordedNotices(approved, notices);

  const final = await materialization.run(
    async () => holdFailedBackupRetention(await createRepositoryUpgradePlan(root, host), backups),
    knowledgeStageRefusedByMarker,
  );
  clock.lap("final_plan");
  return {
    schemaVersion: 1,
    operation: "repository_upgrade",
    planId: approved.planId,
    status: final.status,
    appliedStages,
    skippedStages,
    notices,
    knowledgeLint: lint,
    ...(backups === null ? {} : { eventWriterBackupRetention: backups }),
    ...finalPlanFields(final),
    cliAcquisition: "outside_repository_upgrade",
    stageTimings: clock.timings,
  };
}
