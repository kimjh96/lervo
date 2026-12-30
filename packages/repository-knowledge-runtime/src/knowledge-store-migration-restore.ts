// The way back from a knowledge store migration (migration.md "Rollback"). When the cleanup pull
// request has not merged and no owner rule changed in the store since apply, restore closes the
// cleanup and records the restore at once. Otherwise it goes through a restore pull request
// (knowledge-store-migration-restore-pull.ts) and records the restore only once the base branch
// holds everything the store changed since apply. Only paths on the plan's base branch
// are written: an item that lived only in a publication pull request goes back with that pull
// request when restore reopens it. Store history is never rewritten.
import {
  knowledgeStoreMigrationAppliedVersion,
  knowledgeStoreMigrationCycle,
  type KnowledgeStoreMigrationPlan,
} from "@lervo/repository-knowledge";

import { withRepositoryKnowledgeWorkerLock } from "@lervo/repository-knowledge-compiler";
import { retireKnowledgeStoreView } from "./knowledge-store-view-convergence.js";
import {
  knowledgeCleanupBranch,
  reopenImportedPublicationPullRequests,
} from "./knowledge-store-migration-cleanup-pull.js";
import {
  clock,
  KnowledgeStoreMigrationError,
  requireWritable,
  type KnowledgeStoreMigrationContext,
} from "./knowledge-store-migration-context.js";
import type {
  KnowledgeStoreMigrationForge,
  KnowledgeStoreMigrationPullRequest,
} from "./knowledge-store-migration-forge.js";
import {
  readKnowledgeStoreMigrationPlan,
  recordKnowledgeStoreMigrationRestored,
} from "./knowledge-store-migration-records.js";
import {
  knowledgeChangedSinceApply,
  type KnowledgeRestoreNotCarried,
} from "./knowledge-store-migration-restore-carry.js";
import { knowledgeRestorePullRequests } from "./knowledge-store-migration-restore-forge.js";
import {
  backedUpFiles,
  baseTreePaths,
  checkoutPaths,
  restoreMissingFiles,
} from "./knowledge-store-migration-restore-files.js";
import {
  advanceKnowledgeRestorePullRequests,
  carriesAnything,
  restoreChanges,
} from "./knowledge-store-migration-restore-pull.js";
import {
  knowledgeLocalCleanupTag,
  knowledgeLocalEffectCommit,
  restoreKnowledgeCleanupLocally,
} from "./knowledge-store-migration-cleanup-local.js";
import { readKnowledgeStore } from "./knowledge-store.js";
import { returnCheckoutPolicy } from "./knowledge-store-policy-authority.js";

export type KnowledgeStoreMigrationRestoreResult =
  | {
      state: "restored";
      planId: string;
      /** Files put back in the checkout because they were missing. */
      restoredFiles: string[];
      /** Files the checkout holds with other bytes; left as they are. */
      keptFiles: string[];
      /**
       * Whether restore set the checkout's policy back to `repository`. No commit or pull request
       * carries that edit, so it waits in the checkout for its owner to commit.
       */
      returnedPolicy: boolean;
      reopenedPublicationPullRequests: number[];
      /** Publication pull requests GitHub would not reopen, such as one whose head moved. */
      notReopenedPublicationPullRequests: number[];
      /**
       * Files only those pull requests held; never written to the checkout. Their bytes stay in
       * the store's history and in the closed pull request.
       */
      notReopenedPublicationFiles: string[];
      /** Items the store changed since apply that the repository does not get back, and why. */
      notCarriedItems: KnowledgeRestoreNotCarried[];
    }
  | {
      /**
       * `restore_declined`: someone closed the follow-up pull request unmerged. Restore stops there
       * until it is reopened or the base branch matches the store.
       */
      state: "restore_opened" | "restore_pending" | "restore_declined";
      planId: string;
      pullRequest: KnowledgeStoreMigrationPullRequest;
      /** Owner rules whose text or lifecycle the store changed since apply; the pull request writes each. */
      carriedRuleIds: string[];
      /** Learned skills the store wrote or removed since apply; the pull request writes each. */
      carriedSkills: string[];
      notCarriedItems: KnowledgeRestoreNotCarried[];
    };

/** The files of the publication pull requests restore could not reopen; nothing else holds them. */
function publicationFilesOf(plan: KnowledgeStoreMigrationPlan, pullRequests: readonly number[]) {
  return plan.items
    .filter(
      (item) =>
        item.from.source === "publication_pull_request" &&
        pullRequests.includes(item.from.pullRequest),
    )
    .map((item) => item.path);
}

const RESTORE_ATTEMPTS = 3;

type RestoredCheckout = Pick<
  Extract<KnowledgeStoreMigrationRestoreResult, { state: "restored" }>,
  "restoredFiles" | "keptFiles" | "returnedPolicy"
>;

const UNCHANGED_CHECKOUT: RestoredCheckout = {
  restoredFiles: [],
  keptFiles: [],
  returnedPolicy: false,
};

/** What restore compared changed before it could act; it compares again. */
type Moved = "store_moved" | "cleanup_merged";

/**
 * Closes the plan's open cleanup. One that merged meanwhile took the files off the base branch, so
 * restore must start again and revert it.
 */
async function closeCleanup(
  forge: KnowledgeStoreMigrationForge,
  branch: string,
  planId: string,
): Promise<"closed" | "cleanup_merged"> {
  const open = await forge.pullRequest(branch);
  if (open?.state === "merged") return "cleanup_merged";
  if (open?.state !== "open") return "closed";
  const failure = await forge
    .closePullRequest(
      open.number,
      `Lervo is restoring this repository's knowledge to the repository (plan ${planId}).`,
    )
    .then(
      () => null,
      (error: unknown) => ({ error }),
    );
  const now = await forge.pullRequestByNumber(open.number);
  if (now?.state === "merged") return "cleanup_merged";
  if (failure !== null) throw failure.error;
  return "closed";
}

/**
 * Restores a repository to `repository` authority. Run again after the restore pull request
 * merges, it records the restore once the base branch holds everything the store changed since
 * apply; run on a plan already restored, it changes nothing. A store that moves while restore
 * compares is compared again, so nothing stated meanwhile is left only in the store.
 */
export async function restoreKnowledgeStoreMigration(
  context: KnowledgeStoreMigrationContext,
  options: { planId: string },
): Promise<KnowledgeStoreMigrationRestoreResult> {
  for (let attempt = 1; ; attempt += 1) {
    const result = await restoreOnce(context, options);
    if (result !== "store_moved" && result !== "cleanup_merged") return result;
    if (attempt >= RESTORE_ATTEMPTS)
      throw new KnowledgeStoreMigrationError(
        "knowledge_store_migration_restore_raced",
        `The store or the cleanup pull request changed during each of ${RESTORE_ATTEMPTS} restore attempts of plan ${options.planId}; the restore was not recorded. Run it again.`,
      );
  }
}

async function restoreOnce(
  context: KnowledgeStoreMigrationContext,
  options: { planId: string },
): Promise<KnowledgeStoreMigrationRestoreResult | Moved> {
  const { storage } = context;
  requireWritable(storage);
  const ledger = readKnowledgeStore(storage);
  const record = ledger.migrations.get(options.planId);
  if (record === undefined)
    throw new KnowledgeStoreMigrationError(
      "knowledge_store_migration_plan_unknown",
      `This store has no plan ${options.planId}.`,
    );
  const plan = await readKnowledgeStoreMigrationPlan(storage, record);
  if (ledger.appliedPlans.get(storage.manifest.projectId) !== options.planId) {
    if (record.phases.at(-1)?.phase === "restored")
      return restored(
        plan,
        UNCHANGED_CHECKOUT,
        { reopened: [], notReopened: await closedPublicationPullRequests(context.forge, plan) },
        [],
      );
    throw new KnowledgeStoreMigrationError(
      "knowledge_store_migration_not_applied",
      `Plan ${options.planId} is not the plan this repository's store authority came from.`,
    );
  }
  const cycle = knowledgeStoreMigrationCycle(record);
  const carry = await knowledgeChangedSinceApply(
    storage,
    ledger,
    plan,
    knowledgeStoreMigrationAppliedVersion(record)!,
  );
  const finish = async (checkout: RestoredCheckout) => {
    // Reopened before the record: an interruption between them runs this step again, while one
    // after the record would leave the pull requests closed with no run that reopens them.
    const publication = await reopenImportedPublicationPullRequests({ plan, forge: context.forge });
    // Records the plan took from the folder go back to the folder; no commit or pull request does it.
    const uncommitted = await restoreMissingFiles(
      context.repositoryRoot,
      await backedUpFiles(context, plan, checkoutPaths(plan)),
    );
    // `restoredFromVersion` names the store version the repository leaves; the store keeps every
    // version, so a later apply starts from the same history. A version written after the
    // comparison could hold a rule no reader would see again, so it stops the record.
    if (!recordKnowledgeStoreMigrationRestored(storage, record, ledger.version, clock(context)))
      return "store_moved" as const;
    // The convergence view served store authority only. Under the worker lock no turn uses it;
    // a busy lock leaves it for the worker, which retires it on its next repository turn.
    await withRepositoryKnowledgeWorkerLock(context.repositoryRoot, "store_view_retirement", () =>
      retireKnowledgeStoreView(context.repositoryRoot),
    ).catch(() => undefined);
    return restored(
      plan,
      {
        ...checkout,
        restoredFiles: [...checkout.restoredFiles, ...uncommitted.restoredFiles].sort(),
        keptFiles: [...checkout.keptFiles, ...uncommitted.keptFiles].sort(),
      },
      publication,
      carry.notCarried,
    );
  };
  // pli_b0304b57: a local plan's cleanup is a local commit, so its restore is one too.
  if (plan.baseSource === "local") {
    const tag = knowledgeLocalCleanupTag(plan.planId, cycle);
    const cleaned =
      (await knowledgeLocalEffectCommit(context.repositoryRoot, "knowledge_store_cleanup", tag)) !==
      null;
    await restoreKnowledgeCleanupLocally({
      context,
      plan,
      cycle,
      extra: restoreChanges(
        cleaned ? await backedUpFiles(context, plan, baseTreePaths(plan)) : null,
        carry,
      ),
    });
    return finish({
      restoredFiles: cleaned
        ? plan.items.filter((item) => item.from.source !== "checkout").map((item) => item.path)
        : [],
      keptFiles: [],
      returnedPolicy: await returnCheckoutPolicy(context.repositoryRoot),
    });
  }
  const cleanupBranch = knowledgeCleanupBranch(options.planId, cycle);
  // Once a restore pull request is open or merged, its branch or the base may hold what the store
  // has since taken back, so only the pull requests' comparison can say the restore is done.
  const {
    cleanup,
    restore: restorePull,
    forgeAnswered,
  } = await knowledgeRestorePullRequests(context, plan, cycle);
  const restoreUnderway = restorePull?.state === "open" || restorePull?.state === "merged";
  if (cleanup?.state !== "merged" && !restoreUnderway && !carriesAnything(carry)) {
    if (
      forgeAnswered &&
      (await closeCleanup(context.forge, cleanupBranch, plan.planId)) === "cleanup_merged"
    )
      return "cleanup_merged";
    return finish({
      ...(await restoreMissingFiles(
        context.repositoryRoot,
        await backedUpFiles(context, plan, baseTreePaths(plan)),
      )),
      returnedPolicy: await returnCheckoutPolicy(context.repositoryRoot),
    });
  }
  if (cleanup?.state === "merged" && cleanup.mergeCommit === null)
    throw new KnowledgeStoreMigrationError(
      "knowledge_store_migration_not_applied",
      `The cleanup pull request #${cleanup.number} merged without a merge commit Lervo can revert.`,
    );
  const pulls = await advanceKnowledgeRestorePullRequests({
    context,
    plan,
    cycle,
    carry,
    revert: cleanup?.state === "merged" ? cleanup.mergeCommit : null,
    backedUpFiles: () => backedUpFiles(context, plan, baseTreePaths(plan)),
    // A merged cleanup is the one `revert` names; only one that merged meanwhile starts again.
    beforeFirstPush: async () =>
      cleanup?.state === "merged" ||
      (await closeCleanup(context.forge, cleanupBranch, plan.planId)) === "closed",
  });
  if (pulls === "cleanup_merged") return pulls;
  // The base branch's policy names the repository now. An edit here would block the pull that
  // brings it, so the checkout waits for that pull.
  if (pulls === "base_holds_carry") return finish(UNCHANGED_CHECKOUT);
  return {
    state: pulls.state,
    planId: options.planId,
    pullRequest: pulls.pullRequest,
    carriedRuleIds: carry.ruleIds,
    carriedSkills: carry.skills,
    notCarriedItems: carry.notCarried,
  };
}

/** The imported publication pull requests that are closed unmerged now. */
async function closedPublicationPullRequests(
  forge: KnowledgeStoreMigrationForge,
  plan: KnowledgeStoreMigrationPlan,
): Promise<number[]> {
  const closed: number[] = [];
  for (const pull of plan.publicationPullRequests)
    if ((await forge.pullRequestByNumber(pull.number))?.state === "closed")
      closed.push(pull.number);
  return closed;
}

function restored(
  plan: KnowledgeStoreMigrationPlan,
  checkout: RestoredCheckout,
  publication: { reopened: number[]; notReopened: number[] },
  notCarriedItems: KnowledgeRestoreNotCarried[],
): KnowledgeStoreMigrationRestoreResult {
  const { reopened, notReopened } = publication;
  return {
    state: "restored",
    planId: plan.planId,
    ...checkout,
    reopenedPublicationPullRequests: reopened,
    notReopenedPublicationPullRequests: notReopened,
    notReopenedPublicationFiles: publicationFilesOf(plan, notReopened),
    notCarriedItems,
  };
}
