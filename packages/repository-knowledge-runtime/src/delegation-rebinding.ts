import { listAgents } from "@lervo/agent-workforce";
import type { ProjectStorage } from "@lervo/project-storage";
import { canonicalJson } from "@lervo/repository-knowledge";
import { verificationSuiteHash } from "@lervo/verification";

import {
  convergenceDelegationPlanHash,
  parseConvergenceDelegation,
  type ConvergenceDelegation,
  type ConvergenceRoleBinding,
  type ConvergenceWorkerRole,
} from "./delegation-contract.js";
import { localRoleBinding } from "./delegation-seeding.js";
import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import { suiteDeletionCommit } from "./suite-deletion.js";
import { withoutToolGeneratedAssetDispositions } from "./tool-generated-asset-dispositions.js";
import {
  DEFAULT_KNOWLEDGE_SUITE_ID,
  ensureDefaultKnowledgeSuite,
  loadConvergenceSuite,
  repositorySuiteIds,
  selectOwnerSuite,
  selectRepositoryDefaultSuite,
  unboundSuiteFailure,
} from "./default-knowledge-suite.js";

const WORKER_ROLES: readonly ConvergenceWorkerRole[] = [
  "generator",
  "reviewer",
  "writer",
  "integrator",
];

/**
 * ADR-0758: the suite that replaces a bound owner suite a commit reachable from `HEAD` deleted,
 * chosen as seeding chooses now, with Lervo's default installed when no suite remains to bind.
 * Several unnamed owner suites stay the owner's choice, as for a seed. Null when the suite is still
 * here, or no commit deleted it, so the binding stays and fails as before.
 */
async function successorOfDeletedSuite(input: {
  storage: ProjectStorage;
  suiteId: string;
  names: readonly string[];
  now: Date;
}): Promise<string | null> {
  const root = input.storage.paths.repositoryRoot;
  if (input.names.includes(input.suiteId)) return null;
  if ((await suiteDeletionCommit(root, input.suiteId)) === null) return null;
  const chosen = selectRepositoryDefaultSuite(input.names);
  if (chosen !== null) return chosen;
  const failure = unboundSuiteFailure(input.names);
  if (failure !== "convergence_seed_verification_missing")
    throw new KnowledgeConvergenceRuntimeError(failure);
  await ensureDefaultKnowledgeSuite({ storage: input.storage, now: input.now });
  return DEFAULT_KNOWLEDGE_SUITE_ID;
}

/**
 * Identity-preserving rebind (ADR-0471). A Lervo-managed upgrade can rewrite a delegation-bound
 * verification suite or refresh a built-in role contract; the delegation then pins stale hashes
 * and fails its own binding check. The rebind keeps every scope identifier — suite IDs, role IDs,
 * roots, providers, ceilings, integration target, parent, reviewer, and expiry — and refreshes
 * only the content hashes those identifiers resolve to now. Two suite IDs may change, each to the
 * suite seeding would bind now: Lervo's default once an owner suite exists (ADR-0655), and an
 * owner suite a base-branch commit deleted (ADR-0758). Any other changed identifier is a scope
 * change and still needs an owner-reviewed delegation. Null means nothing drifted, or the parent
 * agent is no longer active here, so no rebind is possible.
 */
export async function reboundConvergenceDelegation(input: {
  storage: ProjectStorage;
  current: ConvergenceDelegation;
  now: Date;
}): Promise<{ delegation: ConvergenceDelegation; reviewedManifestBytes?: Uint8Array } | null> {
  const { current } = input;
  const root = input.storage.paths.repositoryRoot;
  const parent = (await listAgents(root, { readOnly: true })).find(
    (agent) => agent.agentId === current.parentAgentId && agent.status === "active",
  );
  if (parent === undefined) return null;
  const roles = {} as Record<ConvergenceWorkerRole, ConvergenceRoleBinding>;
  for (const role of WORKER_ROLES)
    roles[role] = await localRoleBinding({
      root,
      projectId: current.projectId,
      roleId: current.roles[role].roleId,
      provider: current.providers[0]!,
      parent,
      now: input.now,
    });
  const names = await repositorySuiteIds(root);
  // ADR-0655: Lervo's default suite gives way to the owner's own suite once one exists.
  const ownerSuite = selectOwnerSuite(names);
  const verification: ConvergenceDelegation["verification"] = [];
  for (const suite of current.verification) {
    const suiteId =
      suite.suiteId === DEFAULT_KNOWLEDGE_SUITE_ID
        ? (ownerSuite ?? suite.suiteId)
        : ((await successorOfDeletedSuite({
            storage: input.storage,
            suiteId: suite.suiteId,
            names,
            now: input.now,
          })) ?? suite.suiteId);
    // A successor the delegation already binds is bound once.
    if (verification.some((bound) => bound.suiteId === suiteId)) continue;
    verification.push({
      suiteId,
      suiteHash: verificationSuiteHash(await loadConvergenceSuite(root, suiteId)),
    });
  }
  // ADR-0491: tool-generated files leave the asset declarations in the same rebind.
  const assets = await withoutToolGeneratedAssetDispositions(root, current);
  const { review: _currentReview, ...rest } = structuredClone({
    ...current,
    ...(assets?.delegation ?? {}),
  });
  const plan: Omit<ConvergenceDelegation, "review"> = {
    ...rest,
    parentRoleHash: parent.roleContractHash,
    roles,
    verification,
  };
  const { review: _review, ...unchanged } = current;
  if (canonicalJson(plan) === canonicalJson(unchanged)) return null;
  const delegation = parseConvergenceDelegation({
    ...plan,
    // ADR-0478: a rebind is a continuation, not a review; equal inputs give equal bytes.
    review: {
      reviewerAgentId: current.review.reviewerAgentId,
      reviewedAt: current.review.reviewedAt,
      planHash: convergenceDelegationPlanHash(plan),
    },
  });
  return assets?.reviewedManifestBytes === undefined
    ? { delegation }
    : { delegation, reviewedManifestBytes: assets.reviewedManifestBytes };
}
