import type { ProjectStorage } from "@lervo/project-storage";
import type { OutboxStore } from "@lervo/storage-contract";
import { withProcessCostScope } from "@lervo/repository-knowledge";

import type { ConvergenceOwnerVerdict } from "./convergence-owner-verdict.js";
import { convergenceEvaluationContract } from "./evaluation-contract.js";
import { evaluationFingerprint, ownershipFingerprint } from "./resident-ownership.js";
import {
  convergenceSourceFingerprint,
  type ConvergenceSourceFingerprint,
} from "./source-fingerprint.js";

/**
 * The resident's whole change fence: the repository observation (ADR-0461), folded with this
 * host's ownership role (ADR-0466) and the evaluation contract (ADR-0485). A non-owner observes the lighter digest (ADR-0599).
 */
export function residentFingerprint(input: {
  repositoryRoot: string;
  events: OutboxStore;
  paths?: ProjectStorage["paths"];
  wakeOffsetMilliseconds: number;
  owner: ConvergenceOwnerVerdict | null;
}): Promise<ConvergenceSourceFingerprint> {
  return withProcessCostScope("fingerprint", async () =>
    evaluationFingerprint(
      ownershipFingerprint(
        await convergenceSourceFingerprint({
          repositoryRoot: input.repositoryRoot,
          events: input.events,
          ...(input.paths === undefined ? {} : { paths: input.paths }),
          wakeOffsetMilliseconds: input.wakeOffsetMilliseconds,
          owner: input.owner === null || input.owner.role === "owner",
        }),
        input.owner,
      ),
      convergenceEvaluationContract(),
    ),
  );
}
