import { openProjectStorage } from "@lervo/project-storage";
import {
  canonicalJson,
  loadRepositoryKnowledgePolicy,
  sha256,
  workstreamFreshnessPolicy,
} from "@lervo/repository-knowledge";
import { createSearchQueryProjection, searchQueryProjectorBuildId } from "@lervo/search";

import { terminalWorkOf, type TerminalWorkSession } from "./terminal-work-context.js";
import { observeWorkstreamFreshness } from "./workstream-repository-head.js";
import { inspectRecordedWorkstream } from "./workstream-first-history.js";

/** Compact prompts never project queries; this deterministic projector truthfully emits none. */
const compactQueryProjector = {
  id: "lervo.terminal-compact",
  version: 1,
  buildId: searchQueryProjectorBuildId("lervo.terminal-compact-projector.v1"),
};

/**
 * What the repository's store and the checkout's policy give the context: the workstream with its
 * freshness, or the problem that keeps it unverified, and the agent's work.
 */
export async function readCompactStore({
  root,
  checkout,
  workSession,
  requestDigest,
  observedAt,
}: {
  readonly root: string;
  /** The checkout whose policy and workstream are read. */
  readonly checkout: string;
  readonly workSession: TerminalWorkSession | undefined;
  readonly requestDigest: string;
  readonly observedAt: Date;
}) {
  const storage = await openProjectStorage(root);
  try {
    const [policy, { snapshot: currentWorkstream, problem }] = await Promise.all([
      loadRepositoryKnowledgePolicy(checkout),
      inspectRecordedWorkstream(storage, checkout),
    ]);
    const workstreamFreshness =
      currentWorkstream === null
        ? null
        : await observeWorkstreamFreshness({
            root: checkout,
            snapshot: currentWorkstream,
            policy: workstreamFreshnessPolicy(policy),
            observedAt,
          });
    const queryProjection = createSearchQueryProjection({
      projector: compactQueryProjector,
      requestDigest,
      contextDigest: sha256(canonicalJson({ contextRequirement: "none" })),
      projectorResultDigest: sha256("lervo.terminal-compact.no-queries"),
      requestedLanguage: policy.publication.language,
      queries: [],
      durationMs: 0,
      status: "empty",
    });
    return {
      publicationLanguage: policy.publication.language,
      queryProjection,
      currentWorkstream,
      workstreamProblem: problem,
      workstreamFreshness,
      work: await terminalWorkOf(storage, workSession),
      projectId: storage.manifest.projectId,
    };
  } finally {
    await storage.close();
  }
}
