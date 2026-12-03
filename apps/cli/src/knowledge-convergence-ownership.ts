import { hostname, release } from "node:os";

import type { ProjectStorage } from "@lervo/project-storage";
import {
  ConvergenceContinuity,
  ConvergenceOwnership,
  convergenceHostLabel,
  defaultConvergenceContinuityPolicyPath,
  type InstructionCandidateExchangeTransport,
  type KnowledgeHubChangeTransport,
} from "@lervo/repository-knowledge-runtime";
import {
  createHubKnowledgeChangeClient,
  createHubKnowledgeConvergenceHostClient,
  createHubKnowledgeConvergenceOwnerClient,
  createHubKnowledgeInstructionCandidateClient,
} from "@lervo/sync";

import { knowledgeHostHubCandidates } from "./knowledge-host-hub-candidates.js";

/** Composes the ADR-0466 owner with the Hub lease adapter for CLI-hosted knowledge workers. */
export function createKnowledgeConvergenceOwnership(
  storage: ProjectStorage,
  provider?: "codex" | "claude",
): ConvergenceOwnership {
  return new ConvergenceOwnership({
    storage,
    ...(provider === undefined ? {} : { provider }),
    transport: (target) => createHubKnowledgeConvergenceOwnerClient(target),
    continuityPolicyPath: defaultConvergenceContinuityPolicyPath(),
  });
}

/** ADR-0467: exchanges owner-rule candidates through the same Hub as the owner lease. */
export const instructionCandidateTransport: InstructionCandidateExchangeTransport = (target) =>
  createHubKnowledgeInstructionCandidateClient(target);

/** ADR-0602: waits on the same Hub for another host's knowledge coordination changes. */
export const knowledgeHubChangeTransport: KnowledgeHubChangeTransport = (target) =>
  createHubKnowledgeChangeClient(target);

/**
 * ADR-0469 continuity for a CLI-hosted resident or worker. Hub candidates come from the Node
 * registered for this checkout, then from other Hub-coordinated repositories on this host.
 */
export function createKnowledgeConvergenceContinuity(
  storage: ProjectStorage,
): ConvergenceContinuity {
  return new ConvergenceContinuity({
    storage,
    policyPath: defaultConvergenceContinuityPolicyPath(),
    hubCandidates: () => knowledgeHostHubCandidates(storage.paths.repositoryRoot),
    transport: (target) => createHubKnowledgeConvergenceHostClient(target),
    hostLabel: convergenceHostLabel({
      platform: process.platform,
      release: release(),
      hostname: hostname(),
    }),
  });
}
