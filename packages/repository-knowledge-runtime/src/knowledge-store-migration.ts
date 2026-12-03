// The knowledge store migration of one repository (ADR-0687 "Migration and rollback",
// migration.md): plan, apply, verify, and restore. Each step composes the planning, import, record,
// Git, and forge modules; none waits for an owner (ADR-0561). Apply backs up every file byte for
// byte first and is idempotent; restore is the way back.
import type { KnowledgeStoreStorage } from "@lervo/project-storage";
import {
  knowledgeStoreMigrationAppliedVersion,
  knowledgeStoreMigrationCycle,
  knowledgeAuthority,
  knowledgeStoreMigrationMeasuredCheck,
  sha256,
  checkKnowledgeStoreMigration,
  type KnowledgeStoreMigrationBlocker,
  type KnowledgeStoreMigrationCheck,
  type KnowledgeStoreMigrationPlan,
  type KnowledgeStoreMigrationVerification,
} from "@lervo/repository-knowledge";

import {
  closeImportedPublicationPullRequests,
  openKnowledgeCleanupPullRequest,
} from "./knowledge-store-migration-cleanup-pull.js";
import type { KnowledgeStoreMigrationPullRequest } from "./knowledge-store-migration-forge.js";
import { readBlobs, remoteDefaultBranch, treeEntries } from "./knowledge-store-migration-git.js";
import { importKnowledgeStoreMigrationPlan } from "./knowledge-store-migration-import.js";
import { collectKnowledgeStoreMigrationPlan } from "./knowledge-store-migration-planning.js";
import {
  readKnowledgeStoreMigrationPlan,
  recordKnowledgeStoreMigrationPhase,
  storeKnowledgeStoreMigrationPlan,
  writeKnowledgeStoreMigrationBackup,
} from "./knowledge-store-migration-records.js";
import { readKnowledgeStore } from "./knowledge-store.js";
import { knowledgeStoreIdentityKey } from "./knowledge-store-identity.js";
import { DEFAULT_KNOWLEDGE_PUBLICATION_BRANCH } from "./knowledge-publication-readiness.js";
import { knowledgeStoreMigrationGate } from "./knowledge-store-migration-gate.js";
import { commitKnowledgeCleanupLocally } from "./knowledge-store-migration-cleanup-local.js";

import {
  clock,
  KnowledgeStoreMigrationError,
  recordOf,
  remoteOf,
  requireWritable,
  type KnowledgeStoreMigrationContext,
} from "./knowledge-store-migration-context.js";

async function planNow(context: KnowledgeStoreMigrationContext) {
  const remote = remoteOf(context);
  return collectKnowledgeStoreMigrationPlan({
    repositoryRoot: context.repositoryRoot,
    evidenceRoot: context.evidenceRoot,
    storage: context.storage,
    forge: context.forge,
    identity: await knowledgeStoreIdentityKey(context.storage.manifest.projectId),
    remote,
    baseBranch: context.baseBranch ?? (await remoteDefaultBranch(context.repositoryRoot, remote)),
  });
}

export interface KnowledgeStoreMigrationPlanResult {
  plan: KnowledgeStoreMigrationPlan;
  blockers: KnowledgeStoreMigrationBlocker[];
  /** Whether `knowledge.migration.recorded` (`planned`) was recorded; never with a blocker. */
  recorded: boolean;
  /** For a local plan: knowledge files only the remote holds, which the plan does not move. */
  remoteOnly: string[];
}

/** Plans the move and, with `record` and no blocker, records `phase: planned`. */
export async function planKnowledgeStoreMigration(
  context: KnowledgeStoreMigrationContext,
  options: { record: boolean },
): Promise<KnowledgeStoreMigrationPlanResult> {
  const { plan, blockers, remoteOnly } = await planNow(context);
  if (!options.record || blockers.length > 0)
    return { plan, blockers, recorded: false, remoteOnly };
  requireWritable(context.storage);
  const planDigest = await storeKnowledgeStoreMigrationPlan(context.storage, plan);
  recordKnowledgeStoreMigrationPhase(
    context.storage,
    recordOf(plan, planDigest),
    { phase: "planned", storeVersion: readKnowledgeStore(context.storage).version },
    clock(context),
  );
  return { plan, blockers, recorded: true, remoteOnly };
}

export interface KnowledgeStoreMigrationApplyResult {
  planId: string;
  storeVersion: number;
  /** `false` when an earlier apply of this plan already imported it. */
  imported: boolean;
  closedPublicationPullRequests: number[];
  /** Imported publication pull requests whose head moved since the plan; never closed. */
  publicationPullRequestsLeftOpen: number[];
  /** Null for a local plan, whose cleanup is `cleanupCommit` instead. */
  cleanupPullRequest: KnowledgeStoreMigrationPullRequest | null;
  /** A local plan's cleanup commit on the checkout's base branch. */
  cleanupCommit: string | null;
  /** User-owned documents whose links to moved files wait in a proposal for the owner. */
  linkProposals: string[];
  verification: KnowledgeStoreMigrationVerifyResult;
}

/** Every planned file's bytes, and each companion's, from the plan's revisions. */
async function backupFiles(
  repositoryRoot: string,
  plan: KnowledgeStoreMigrationPlan,
  contents: ReadonlyMap<string, Uint8Array>,
) {
  const companions = plan.items.flatMap((item) => item.companions);
  const entries =
    companions.length === 0 ? [] : await treeEntries(repositoryRoot, plan.baseRevision, companions);
  const blobs = await readBlobs(
    repositoryRoot,
    entries.map((entry) => entry.blob),
  );
  return [
    ...plan.items.map((item) => ({
      path: item.path,
      contentHash: item.contentHash,
      mode: "100644",
      bytes: contents.get(item.contentHash)!,
    })),
    ...entries.map((entry) => {
      const bytes = new Uint8Array(blobs.get(entry.blob)!);
      return { path: entry.path, contentHash: sha256(bytes), mode: entry.mode, bytes };
    }),
  ];
}

/**
 * Applies the plan: backup, import with history, `store` authority, then the forge steps. Run
 * again after an interruption, it skips what is done and finishes the rest. `planId` names the
 * plan Sena posted; apply refuses when planning again gives another plan.
 */
export async function applyKnowledgeStoreMigration(
  context: KnowledgeStoreMigrationContext,
  options: { planId?: string } = {},
): Promise<KnowledgeStoreMigrationApplyResult> {
  const { storage } = context;
  requireWritable(storage);
  const gate = knowledgeStoreMigrationGate(storage, context);
  if (gate !== null) throw new KnowledgeStoreMigrationError(gate.code, gate.message);
  const repositoryId = storage.manifest.projectId;
  const ledger = readKnowledgeStore(storage);
  const appliedPlanId = ledger.appliedPlans.get(repositoryId);
  if (
    appliedPlanId !== undefined &&
    options.planId !== undefined &&
    appliedPlanId !== options.planId
  )
    throw new KnowledgeStoreMigrationError(
      "knowledge_store_migration_other_plan_applied",
      `This repository's knowledge already moved under plan ${appliedPlanId}.`,
    );
  let plan: KnowledgeStoreMigrationPlan;
  let imported = false;
  if (appliedPlanId !== undefined) {
    plan = await readKnowledgeStoreMigrationPlan(storage, ledger.migrations.get(appliedPlanId)!);
  } else {
    const planning = await planNow(context);
    if (planning.blockers.length > 0)
      throw new KnowledgeStoreMigrationError(
        "knowledge_store_migration_blocked",
        `The plan has ${planning.blockers.length} blocker(s); nothing was changed.`,
        planning.blockers,
      );
    plan = planning.plan;
    if (options.planId !== undefined && plan.planId !== options.planId)
      throw new KnowledgeStoreMigrationError(
        "knowledge_store_migration_plan_stale",
        `Planning again gives ${plan.planId}, not ${options.planId}: the base branch, a publication pull request, the capture queue, or the store changed. Post the new plan and apply it.`,
      );
    const planDigest = await storeKnowledgeStoreMigrationPlan(storage, plan);
    const record = recordOf(plan, planDigest);
    recordKnowledgeStoreMigrationPhase(
      storage,
      record,
      { phase: "planned", storeVersion: readKnowledgeStore(storage).version },
      clock(context),
    );
    await writeKnowledgeStoreMigrationBackup({
      projectId: repositoryId,
      planId: plan.planId,
      files: await backupFiles(context.repositoryRoot, plan, planning.contents),
    });
    const storeVersion = await importKnowledgeStoreMigrationPlan(storage, {
      plan,
      planDigest,
      contents: planning.contents,
      now: clock(context),
    });
    recordKnowledgeStoreMigrationPhase(
      storage,
      record,
      { phase: "applied", storeVersion },
      clock(context),
    );
    imported = true;
  }
  const publication = await closeImportedPublicationPullRequests({
    plan,
    forge: context.forge,
    open: await context.forge.openPullRequests(DEFAULT_KNOWLEDGE_PUBLICATION_BRANCH),
  });
  const cycle = knowledgeStoreMigrationCycle(
    readKnowledgeStore(storage).migrations.get(plan.planId),
  );
  // pli_b0304b57: a plan read from the checkout's own base, which its remote lacks, pushes nothing.
  // Its cleanup deletes files at once, unlike a pull request nobody merged yet, so it is verified
  // first and a failed check commits nothing.
  if (plan.baseSource === "local") {
    const verification = await verifyKnowledgeStoreMigration(context, { planId: plan.planId });
    const failed = verification.checks.some((check) => check.result === "failed");
    const local = failed ? null : await commitKnowledgeCleanupLocally(context, plan, cycle);
    return {
      planId: plan.planId,
      storeVersion: readKnowledgeStore(storage).version,
      imported,
      closedPublicationPullRequests: publication.closed,
      publicationPullRequestsLeftOpen: publication.leftOpen,
      cleanupPullRequest: null,
      cleanupCommit: local?.commit ?? null,
      linkProposals: local?.linkProposals ?? [],
      verification,
    };
  }
  const cleanupPullRequest = await openKnowledgeCleanupPullRequest({
    repositoryRoot: context.repositoryRoot,
    remote: remoteOf(context),
    plan,
    cycle,
    forge: context.forge,
  });
  const verification = await verifyKnowledgeStoreMigration(context, { planId: plan.planId });
  return {
    planId: plan.planId,
    storeVersion: readKnowledgeStore(storage).version,
    imported,
    closedPublicationPullRequests: publication.closed,
    publicationPullRequestsLeftOpen: publication.leftOpen,
    cleanupPullRequest,
    cleanupCommit: null,
    linkProposals: [],
    verification,
  };
}

export interface KnowledgeStoreMigrationVerifyResult extends KnowledgeStoreMigrationVerification {
  /** The baseline's measured checks this record does not carry yet; never counted as passed. */
  pendingChecks: string[];
}

/**
 * Records `phase: verified` with the store's own checks and each measured check given. A failed
 * check leaves the authority as it is and is reported; restore is the way back.
 */
export async function verifyKnowledgeStoreMigration(
  context: KnowledgeStoreMigrationContext,
  options: { planId: string; measured?: readonly KnowledgeStoreMigrationCheck[] },
): Promise<KnowledgeStoreMigrationVerifyResult> {
  const { storage } = context;
  requireWritable(storage);
  const ledger = readKnowledgeStore(storage);
  const record = ledger.migrations.get(options.planId);
  if (record === undefined || !record.phases.some((phase) => phase.phase === "applied"))
    throw new KnowledgeStoreMigrationError(
      "knowledge_store_migration_not_applied",
      `Plan ${options.planId} was not applied in this store.`,
    );
  const plan = await readKnowledgeStoreMigrationPlan(storage, record);
  // Compared with the store as this cycle's apply left it: a rule edited or retired since then is
  // ordinary store history, not a failed move.
  const verification = checkKnowledgeStoreMigration(
    plan,
    ledger,
    knowledgeStoreMigrationAppliedVersion(record)!,
  );
  const measured = (options.measured ?? []).filter((check) =>
    knowledgeStoreMigrationMeasuredCheck(check.checkId),
  );
  // Measured results an earlier verify of this cycle recorded stay; a newer result replaces one.
  const earlier = new Map<string, KnowledgeStoreMigrationCheck>();
  const cycleStart = record.phases.findLastIndex((phase) => phase.phase === "applied");
  for (const phase of record.phases.slice(cycleStart))
    for (const check of phase.phase === "verified" ? (phase.checks ?? []) : [])
      if (knowledgeStoreMigrationMeasuredCheck(check.checkId)) earlier.set(check.checkId, check);
  for (const check of measured) earlier.set(check.checkId, check);
  const checks = [...verification.checks, ...earlier.values()];
  recordKnowledgeStoreMigrationPhase(
    storage,
    record,
    { phase: "verified", storeVersion: ledger.version, checks },
    clock(context),
  );
  return {
    ...verification,
    checks,
    pendingChecks: [
      "change_to_delivery",
      "hit_rate_per_turn",
      "same_version_everywhere",
      "hub_or_network_down",
      "freshness_throughput",
      "regression_list",
    ].filter((checkId) => !earlier.has(checkId)),
  };
}

/** The repository's authority, its applied plan, and every phase recorded, for status output. */
export function knowledgeStoreMigrationStatus(storage: KnowledgeStoreStorage) {
  const ledger = readKnowledgeStore(storage);
  const repositoryId = storage.manifest.projectId;
  return {
    authority: knowledgeAuthority(ledger, repositoryId),
    storeVersion: ledger.version,
    appliedPlanId: ledger.appliedPlans.get(repositoryId) ?? null,
    plans: [...ledger.migrations.values()].filter((record) => record.repositoryId === repositoryId),
  };
}
