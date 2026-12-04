import { hostname, release } from "node:os";

import type { ProjectStorage } from "@lervo/project-storage";
import {
  ConvergenceContinuity,
  ConvergenceOwnership,
  convergenceHostLabel,
  defaultConvergenceContinuityPolicyPath,
} from "@lervo/repository-knowledge-runtime";
import { retiredHubSettings } from "@lervo/repository-registry";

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
    hostLabel: convergenceHostLabel({
      platform: process.platform,
      release: release(),
      hostname: hostname(),
    }),
  });
}
