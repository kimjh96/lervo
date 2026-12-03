import { hostname, release } from "node:os";

import type { ProjectStorage } from "@lervo/project-storage";
import {
  ConvergenceContinuity,
  ConvergenceOwnership,
  convergenceHostLabel,
  defaultConvergenceContinuityPolicyPath,
  probeKnowledgePublicationSettings,
  createGitHubKnowledgePublicationForge,
  type KnowledgePublicationForge,
  publishKnowledgeOutputs,
  type KnowledgePublicationOutcome,
  type KnowledgePublicationRepairEvents,
} from "@lervo/repository-knowledge-runtime";
import { retiredHubSettings } from "./knowledge-retired-hub-settings.js";
import { readFollowControl } from "./host-follow-state.js";
import { hostUpgradeLayout, type HostUpgradeLayout } from "./host-upgrade-layout.js";

/** Composes the ADR-0466 owner for CLI-hosted knowledge workers; `standalone` since ADR-0694. */
export function createKnowledgeConvergenceOwnership(
  storage: ProjectStorage,
  provider?: "codex" | "claude",
): ConvergenceOwnership {
  return new ConvergenceOwnership({
    storage,
    ...(provider === undefined ? {} : { provider }),
  });
}

/**
 * Publishes the owner's settled knowledge commits through the host's authenticated `gh`. The
 * caller's event store, when given, receives `knowledge.publication.repaired` (ADR-0473).
 */
export function createKnowledgePublisher(
  repositoryRoot: string,
): (context?: {
  events: KnowledgePublicationRepairEvents;
}) => Promise<KnowledgePublicationOutcome> {
  const github = createGitHubKnowledgePublicationForge({ repositoryRoot });
  // The gate the publisher reads before merging also answers whether a release train holds it.
  const forge: KnowledgePublicationForge = {
    ...github,
    gate: async (number) => (await releaseTrainHold()) ?? github.gate(number),
  };
  return (context) =>
    publishKnowledgeOutputs({
      repositoryRoot,
      forge,
      ...(context === undefined ? {} : { events: context.events }),
    });
}

/**
 * ADR-0469 continuity for a CLI-hosted resident or worker. ADR-0694: Hub settings an earlier
 * release left for this project are reported, never read.
 */
export function createKnowledgeConvergenceContinuity(
  storage: ProjectStorage,
): ConvergenceContinuity {
  return new ConvergenceContinuity({
    storage,
    policyPath: defaultConvergenceContinuityPolicyPath(),
    retiredHubSettings: () => retiredHubSettings(storage.paths.repositoryRoot),
    publication: () =>
      probeKnowledgePublicationSettings({ repositoryRoot: storage.paths.repositoryRoot }),
    hostLabel: convergenceHostLabel({
      platform: process.platform,
      release: release(),
      hostname: hostname(),
    }),
  });
}

/**
 * While this host's release follower is paused, a CLI release train is between its cut and its
 * tag: merging a knowledge publication then moves main and supersedes the release's preparation.
 * The publication waits as at any merge gate and merges once the follower resumes.
 */
export async function releaseTrainHold(
  layout: HostUpgradeLayout = hostUpgradeLayout({}),
): Promise<"release_train" | null> {
  const control = await readFollowControl(layout).catch(() => null);
  return control?.paused === true ? "release_train" : null;
}
