import { planNodeRuntimeRetention, type RuntimeRetentionPlan } from "./node-runtime-retention.js";
import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createCapabilityMigrationPlan } from "@lervo/capabilities";
import { loadProjectManifest } from "@lervo/project";
import { readRepositoryHold } from "@lervo/repository-registry";

import {
  planEventWriterBackupRetention,
  type EventWriterBackupRetentionOutcome,
  type EventWriterBackupRetentionPlan,
} from "./event-writer-backup-retention.js";
import {
  inspectEventWriterStage,
  TARGET_EVENT_SCHEMA_VERSION,
  type EventWriterStage,
} from "./event-writer-activation-stage.js";
import {
  inspectHostResidentService,
  type HostResidentServiceStage,
} from "./knowledge-host-service.js";
import {
  inspectRepositoryReplicaService,
  type RepositoryReplicaServiceStage,
} from "./repository-replica-service.js";
import { upgradeHost, type UpgradeHost } from "./upgrade-host.js";
import {
  inspectKnowledgeStoreStage,
  type KnowledgeStoreStage,
} from "./upgrade-knowledge-store-stage.js";
import { NEEDS_FOREGROUND_UPGRADE, type UpgradeActor } from "./upgrade-actor.js";
import { followerLeavesKnowledgeStage } from "./upgrade-knowledge-ignored.js";
import {
  inspectKnowledgeUpkeepStage,
  type KnowledgeUpkeepStage,
} from "./upgrade-knowledge-upkeep-stage.js";
import { inspectRegisteredNodeUpgrade, type NodeUpgradeStage } from "./upgrade-node.js";
import {
  inspectKnowledge,
  inspectTerminalIntegration,
  inspectWorkforce,
  type KnowledgeStage,
  type TerminalIntegrationStage,
  type WorkforceStage,
} from "./upgrade-stage-inspection.js";
import {
  applicableUpgradeStages,
  deferralReason,
  deferringPrerequisite,
  overallUpgradeStatus,
  upgradeStageDependencies,
  type StageDisposition,
  type UpgradeStageName,
} from "./upgrade-stage-policy.js";
import { readCliPackageVersion } from "./version-command.js";

export interface RepositoryUpgradePlan {
  schemaVersion: 1;
  planKind: "repository_upgrade";
  planId: string;
  repositoryRoot: string;
  projectId: string;
  status: "ready" | "current" | "lervo_debt" | "blocked";
  /**
   * ADR-0561: the owner's hold on this repository, or null. While it is set, every stage that
   * changes the repository is `lervo_debt` with reason `owner_hold` and an apply skips it.
   */
  hold: { reason: string | null; heldAt: string } | null;
  /** Stages an apply of this plan changes, even when another stage is blocked. */
  applicableStages: UpgradeStageName[];
  cli: { version: string; buildHash: string; acquisition: "outside_repository_upgrade" };
  policy: {
    generatedOnlyAutomaticApply: true;
    maximumKnowledgeStages: 16;
    /**
     * ADR-0561 with AGENTS.md invariant 5: Lervo never rewrites user-owned bytes on its own. A
     * reviewed plan that would is held as Lervo debt (`user_owned_content`); only an owner
     * command, or the delegation the owner installed for its roots, applies it.
     */
    userOwnedBytes: "never_automatic_outside_delegation_roots";
    /** ADR-0561: provider hook files are backed up, applied, verified, and restored on failure. */
    providerConfiguration: "backup_apply_verify_restore";
    nodeService: "registered_instance_transactional_reconciliation";
    eventWriter: "backup_then_exact_event_contract_plan";
    knowledgeUpkeep: "default_policy_only_where_no_policy_file_exists";
    hostService: "one_user_service_for_unserved_repositories";
    replicaService: "current_runtime_pointer_and_managed_coordinator";
    stageDependencies: typeof upgradeStageDependencies;
  };
  stages: {
    runtimeRetention: RuntimeRetentionPlan;
    capabilities: {
      disposition: StageDisposition;
      planId: string;
      createCount: number;
      observedProviderSurfaceCount: number;
    };
    workforce: WorkforceStage;
    terminalIntegration: TerminalIntegrationStage;
    knowledge: KnowledgeStage;
    node: Omit<NodeUpgradeStage, "disposition"> & { disposition: StageDisposition };
    eventWriter: EventWriterStage;
    knowledgeStore: KnowledgeStoreStage;
    eventWriterBackupRetention: EventWriterBackupRetentionPlan;
    knowledgeUpkeep: KnowledgeUpkeepStage;
    hostService: HostResidentServiceStage;
    replicaService: RepositoryReplicaServiceStage;
  };
  privacy: {
    scope: "local_plan_and_receipt";
    credentials: "excluded";
    providerContent: "excluded";
    absolutePaths: "repository_root_only";
  };
  failureMeaning: string;
}

function sha256(value: string | Uint8Array): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

function planIdentifier(value: unknown): string {
  return `upg_${createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 24)}`;
}

async function cliBuildHash(): Promise<string> {
  return sha256(await readFile(fileURLToPath(import.meta.url)));
}

function deferredWorkforce(reason: string): WorkforceStage {
  return {
    disposition: "deferred",
    planId: null,
    staleAgentCount: 0,
    staleAssignmentCount: 0,
    status: "deferred",
    reason,
    repositoryRoleRefreshes: [],
  };
}

function deferredKnowledge(reason: string): KnowledgeStage {
  return {
    disposition: "deferred",
    planKind: "knowledge_migration",
    planId: null,
    status: "deferred",
    reason,
    blockers: [],
  };
}

/**
 * A deferred event writer stage keeps its reason; apply re-observes it after the hook runtime
 * and Node stages, so the plan binds no reader observation for it.
 */
async function eventWriterStage(
  repositoryRoot: string,
  dispositions: Partial<Record<UpgradeStageName, StageDisposition>>,
  host: UpgradeHost,
): Promise<EventWriterStage> {
  const deferral = deferringPrerequisite("event_writer", dispositions);
  const inspected = await inspectEventWriterStage(repositoryRoot, host.eventWriter);
  if (deferral === null || inspected.disposition === "current") return inspected;
  return {
    ...inspected,
    disposition: "deferred",
    reason: deferralReason(deferral),
    targetSchemaVersion: TARGET_EVENT_SCHEMA_VERSION,
    authority: null,
    observationHash: null,
    blockers: [],
  };
}

/**
 * The knowledge-store step waits behind an event writer this run activates first; once the writer
 * is current, the step inspects itself.
 */
async function knowledgeStoreStage(
  repositoryRoot: string,
  requested: boolean,
  eventWriter: StageDisposition,
): Promise<KnowledgeStoreStage> {
  const deferral = deferringPrerequisite("knowledge_store", { event_writer: eventWriter });
  if (deferral === null || !requested) return inspectKnowledgeStoreStage(repositoryRoot, requested);
  return {
    disposition: "deferred",
    reason: deferralReason(deferral),
    requested,
    authority: null,
    planId: null,
    blockers: [],
  };
}

/**
 * ADR-0651: after a removal failed in this apply, the final plan holds the stage as Lervo debt
 * instead of `safe_apply`, so the receipt settles and the next pass retries the removal.
 */
export function holdFailedBackupRetention(
  plan: RepositoryUpgradePlan,
  outcome: EventWriterBackupRetentionOutcome | null,
): RepositoryUpgradePlan {
  if (outcome?.failure === undefined) return plan;
  const stages: RepositoryUpgradePlan["stages"] = {
    ...plan.stages,
    eventWriterBackupRetention: {
      ...plan.stages.eventWriterBackupRetention,
      disposition: "lervo_debt",
      reason: outcome.failure.code,
    },
  };
  const status = overallUpgradeStatus(Object.values(stages).map((stage) => stage.disposition));
  const applicableStages = plan.applicableStages.filter(
    (stage) => stage !== "event_writer_backup_retention",
  );
  return { ...plan, stages, status, applicableStages };
}

/**
 * A knowledge stage blocked only because a materialization marker existed. The foreground
 * settlement waits for a live owner and plans again; an interrupted marker refuses before this.
 */
export function knowledgeStageRefusedByMarker(
  plan: Pick<RepositoryUpgradePlan, "stages">,
): boolean {
  return plan.stages.knowledge.reason === "knowledge_recovery_required";
}

/** What every plan promises about how it applies; the plan's `policy`. */
const UPGRADE_POLICY: RepositoryUpgradePlan["policy"] = {
  generatedOnlyAutomaticApply: true,
  maximumKnowledgeStages: 16,
  userOwnedBytes: "never_automatic_outside_delegation_roots",
  providerConfiguration: "backup_apply_verify_restore",
  nodeService: "registered_instance_transactional_reconciliation",
  eventWriter: "backup_then_exact_event_contract_plan",
  knowledgeUpkeep: "default_policy_only_where_no_policy_file_exists",
  hostService: "one_user_service_for_unserved_repositories",
  replicaService: "current_runtime_pointer_and_managed_coordinator",
  stageDependencies: upgradeStageDependencies,
};

export async function createRepositoryUpgradePlan(
  root: string,
  host: UpgradeHost = upgradeHost(),
  options: { knowledgeStore?: boolean; actor?: UpgradeActor } = {},
): Promise<RepositoryUpgradePlan> {
  const repositoryRoot = await realpath(resolve(root));
  const project = await loadProjectManifest(repositoryRoot);
  const hold = await readRepositoryHold(repositoryRoot);
  const version = readCliPackageVersion();
  const capabilities = await createCapabilityMigrationPlan(repositoryRoot);
  const capabilityDisposition: StageDisposition =
    capabilities.status === "ready" ? "safe_apply" : "current";
  const capabilityGate = { capabilities: capabilityDisposition };
  const workforceDeferral = deferringPrerequisite("workforce", capabilityGate);
  const knowledgeDeferral = deferringPrerequisite("knowledge", capabilityGate);
  const [buildHash, workforce, terminal, knowledge, node, hostService, replica] = await Promise.all(
    [
      cliBuildHash(),
      workforceDeferral === null
        ? inspectWorkforce(repositoryRoot)
        : Promise.resolve(deferredWorkforce(deferralReason(workforceDeferral))),
      inspectTerminalIntegration(repositoryRoot, options.actor),
      knowledgeDeferral === null
        ? inspectKnowledge(repositoryRoot)
        : Promise.resolve(deferredKnowledge(deferralReason(knowledgeDeferral))),
      inspectRegisteredNodeUpgrade(
        repositoryRoot,
        project.projectId,
        version,
        host.describeNodeLauncher,
      ),
      inspectHostResidentService(host.hostService),
      inspectRepositoryReplicaService(host.replicaService),
    ],
  );
  const nodeDeferral = deferringPrerequisite("node", { knowledge: knowledge.disposition });
  const nodeStage: RepositoryUpgradePlan["stages"]["node"] =
    nodeDeferral === null || node.stage.disposition !== "safe_apply"
      ? node.stage
      : { ...node.stage, disposition: "deferred", reason: deferralReason(nodeDeferral) };
  const replicaDeferral = deferringPrerequisite("replica_service", {
    node: nodeStage.disposition,
  });
  const replicaService: RepositoryReplicaServiceStage =
    replicaDeferral === null || replica.disposition !== "safe_apply"
      ? replica
      : { ...replica, disposition: "deferred", reason: deferralReason(replicaDeferral) };
  const eventWriter = await eventWriterStage(
    repositoryRoot,
    {
      terminal_integration: terminal.stage.disposition,
      node: nodeStage.disposition,
    },
    host,
  );
  const knowledgeStore = await knowledgeStoreStage(
    repositoryRoot,
    options.knowledgeStore === true,
    eventWriter.disposition,
  );
  const knowledgeUpkeep = await inspectKnowledgeUpkeepStage();
  const runtimeRetention = await planNodeRuntimeRetention(host.runtimeRetention);
  const backupRetention = await planEventWriterBackupRetention(repositoryRoot);
  // ADR-0561: a held repository plans every stage but applies none that changes it.
  const held = <T extends { disposition: StageDisposition }>(stage: T): T =>
    hold === null || (stage.disposition !== "safe_apply" && stage.disposition !== "deferred")
      ? stage
      : ({ ...stage, disposition: "lervo_debt", reason: "owner_hold" } as T);
  // ADR-0708: the host follower writes no repository byte, so a knowledge stage it would apply,
  // now or after an earlier stage, waits for a foreground upgrade. A plan that changes only paths
  // Git ignores leaves nothing to commit, so the follower applies it (pli_4f7ad103).
  const knowledgeNow = held(knowledge).disposition;
  const knowledgeWaits =
    options.actor === "host_follower" &&
    (knowledgeNow === "deferred" ||
      (knowledgeNow === "safe_apply" && followerLeavesKnowledgeStage(knowledge)));
  const heldStages = {
    capabilities: held({ disposition: capabilityDisposition }).disposition,
    workforce: held(workforce),
    terminal: held(terminal.stage),
    knowledge: knowledgeWaits
      ? { ...knowledge, disposition: "lervo_debt" as const, reason: NEEDS_FOREGROUND_UPGRADE }
      : held(knowledge),
    node: held(nodeStage),
    eventWriter: held(eventWriter),
    knowledgeStore: held(knowledgeStore),
    eventWriterBackupRetention: held(backupRetention),
  };
  const dispositions: Record<UpgradeStageName, StageDisposition> = {
    runtime_retention: runtimeRetention.disposition,
    capabilities: heldStages.capabilities,
    workforce: heldStages.workforce.disposition,
    terminal_integration: heldStages.terminal.disposition,
    knowledge: heldStages.knowledge.disposition,
    node: heldStages.node.disposition,
    event_writer: heldStages.eventWriter.disposition,
    knowledge_store: heldStages.knowledgeStore.disposition,
    event_writer_backup_retention: heldStages.eventWriterBackupRetention.disposition,
    knowledge_upkeep: knowledgeUpkeep.disposition,
    host_service: hostService.disposition,
    replica_service: replicaService.disposition,
  };
  const body = {
    schemaVersion: 1 as const,
    planKind: "repository_upgrade" as const,
    repositoryRoot,
    projectId: project.projectId,
    status: overallUpgradeStatus(Object.values(dispositions)),
    hold: hold === null ? null : { reason: hold.reason, heldAt: hold.heldAt },
    applicableStages: applicableUpgradeStages(dispositions),
    cli: { version, buildHash, acquisition: "outside_repository_upgrade" as const },
    policy: UPGRADE_POLICY,
    stages: {
      runtimeRetention,
      capabilities: {
        disposition: heldStages.capabilities,
        planId: capabilities.planId,
        createCount: capabilities.items.filter((item) => item.action === "create").length,
        observedProviderSurfaceCount: capabilities.observedProviderSurfaces.length,
      },
      workforce: heldStages.workforce,
      terminalIntegration: heldStages.terminal,
      knowledge: heldStages.knowledge,
      node: heldStages.node,
      eventWriter: heldStages.eventWriter,
      knowledgeStore: heldStages.knowledgeStore,
      eventWriterBackupRetention: heldStages.eventWriterBackupRetention,
      knowledgeUpkeep,
      hostService,
      replicaService,
    },
    privacy: {
      scope: "local_plan_and_receipt" as const,
      credentials: "excluded" as const,
      providerContent: "excluded" as const,
      absolutePaths: "repository_root_only" as const,
    },
    failureMeaning:
      "A non-current stage is not proof of migration, provider activation, Node readiness, event writer activation, host service readiness, or CLI acquisition. A blocked stage does not prevent applying independent generated-only stages.",
  };
  return { ...body, planId: planIdentifier(body) };
}
