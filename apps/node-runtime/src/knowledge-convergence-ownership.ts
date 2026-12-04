import { hostname, release } from "node:os";

import type { ProjectStorage } from "@lervo/project-storage";
import { retiredHubSettings } from "@lervo/repository-registry";
import {
  ConvergenceContinuity,
  ConvergenceOwnership,
  convergenceHostLabel,
  defaultConvergenceContinuityPolicyPath,
  probeKnowledgePublicationSettings,
  createGitHubKnowledgePublicationForge,
  publishKnowledgeOutputs,
  type KnowledgePublicationOutcome,
  type KnowledgePublicationRepairEvents,
} from "@lervo/repository-knowledge-runtime";

/** Composes the ADR-0466 owner for Node-hosted knowledge residents; `standalone` (ADR-0694). */
export function createKnowledgeConvergenceOwnership(
  storage: ProjectStorage,
  provider: "codex" | "claude",
): ConvergenceOwnership {
  return new ConvergenceOwnership({ storage, provider });
}
/**
 * Publishes the owner's settled knowledge commits through the host's authenticated `gh`. The
 * resident's event store receives `knowledge.publication.repaired` (ADR-0473).
 */
export function createKnowledgePublisher(
  repositoryRoot: string,
): (context?: {
  events: KnowledgePublicationRepairEvents;
}) => Promise<KnowledgePublicationOutcome> {
  const forge = createGitHubKnowledgePublicationForge({ repositoryRoot });
  return (context) =>
    publishKnowledgeOutputs({
      repositoryRoot,
      forge,
      ...(context === undefined ? {} : { events: context.events }),
    });
}

/**
 * ADR-0469 continuity for a Node-hosted resident; one host, so no Hub coordinates (ADR-0694).
 * Hub settings an earlier release left on this host are reported once, as the CLI host does.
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
