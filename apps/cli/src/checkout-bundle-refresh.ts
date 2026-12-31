// Under store authority the background upkeep writes its generated knowledge in a view of its own,
// so nobody but `lervo upgrade` rebuilt the bundle in the checkout, and an upgrade stops before it
// while an earlier plan waits for a review (pli_258bfe50). The resident rebuilds it here (ADR-1139).
import {
  assertNoKnowledgeMaterializationTransaction,
  createKnowledgeMigrationPlan,
  keptStructuralWriteFolders,
} from "@lervo/repository-knowledge";
import { readRepositoryHold, residentCycleFailure } from "@lervo/repository-knowledge-runtime";

import { leavesOnlyRebuildableFiles } from "./generated-effect.js";
import { applyStructuralMaterialization } from "./structural-materialization.js";

/** Why a bundle that does not match its sources was left as it is, with nothing changed. */
export type CheckoutBundleHold =
  /** The owner holds the repository. */
  | "repository_owner_hold"
  /** The plan itself is blocked; `lervo knowledge refresh` names each blocker. */
  | "knowledge_plan_blocked"
  /** It would change a file that Git tracks, or one a person edited. */
  | "checkout_bundle_not_rebuildable";

export type CheckoutBundleRefresh =
  | { status: "current" }
  | { status: "rebuilt"; files: number }
  | { status: "held"; code: CheckoutBundleHold }
  /** The refresh began and could not end; the files are as they were. */
  | { status: "failed"; code: string; detail: string | null };

/** What writes that were killed left in a checkout and Lervo does not delete. */
export type CheckoutBundleLeft =
  /** Each folder, by its path in the repository, may be the only place of a person's save. */
  | { status: "left"; folders: string[] }
  | { status: "left_unread"; code: string; detail: string | null };

/**
 * Rebuilds the generated knowledge of a checkout from its present files. It calls no model and
 * leaves nothing to commit: a plan that changes anything else is held. It never throws, because
 * nothing waits for it.
 */
export async function refreshCheckoutBundle(
  repositoryRoot: string,
): Promise<CheckoutBundleRefresh> {
  try {
    if ((await readRepositoryHold(repositoryRoot)) !== null)
      return { status: "held", code: "repository_owner_hold" };
    await assertNoKnowledgeMaterializationTransaction({ repositoryRoot });
    // The plan depends on the repository's files alone (ADR-0934), so no event log is read.
    const supplementalSources: [] = [];
    const plan = await createKnowledgeMigrationPlan({
      repositoryRoot,
      mode: "refresh",
      supplementalSources,
    });
    if (plan.status !== "ready") return { status: "held", code: "knowledge_plan_blocked" };
    const changed = plan.operations.filter(({ action }) => action !== "unchanged");
    if (changed.length === 0) return { status: "current" };
    if (!(await leavesOnlyRebuildableFiles(repositoryRoot, plan)))
      return { status: "held", code: "checkout_bundle_not_rebuildable" };
    await applyStructuralMaterialization({ plan, supplementalSources });
    return { status: "rebuilt", files: changed.length };
  } catch (error) {
    return { status: "failed", ...residentCycleFailure(error, repositoryRoot) };
  }
}

/** Looks for what killed writes left with a person's bytes in it. It changes nothing, never throws. */
export async function leftByKilledWrites(repositoryRoot: string): Promise<CheckoutBundleLeft> {
  try {
    return { status: "left", folders: await keptStructuralWriteFolders(repositoryRoot) };
  } catch (error) {
    return { status: "left_unread", ...residentCycleFailure(error, repositoryRoot) };
  }
}
