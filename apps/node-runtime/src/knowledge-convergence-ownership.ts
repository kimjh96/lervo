import { hostname, release } from "node:os";

import type { ProjectStorage } from "@lervo/project-storage";
import { retiredHubSettings } from "@lervo/repository-registry";
import {
  ConvergenceContinuity,
  ConvergenceOwnership,
  convergenceHostLabel,
  defaultConvergenceContinuityPolicyPath,
} from "@lervo/repository-knowledge-runtime";

/** Composes the ADR-0466 owner for Node-hosted knowledge residents; `standalone` (ADR-0694). */
export function createKnowledgeConvergenceOwnership(
  storage: ProjectStorage,
  provider: "codex" | "claude",
): ConvergenceOwnership {
  return new ConvergenceOwnership({ storage, provider });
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
    hostLabel: convergenceHostLabel({
      platform: process.platform,
      release: release(),
      hostname: hostname(),
    }),
  });
}
