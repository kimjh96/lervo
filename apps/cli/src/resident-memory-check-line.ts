import type { AgentMemoryCanonResult } from "@lervo/repository-knowledge-runtime";

import type { ResidentLogConditions } from "./resident-log-conditions.js";
import type { ResidentLogStamp } from "./resident-log-stamp.js";

/**
 * One pass of the check of agents' memory against the owner rules (ADR-0973):
 * `{ at, pid, cliVersion, repositoryRoot, memoryCheck, conditions }`. It runs beside full cycles, so
 * it has a line of its own, and `memoryCheck` tells it apart from a cycle's `result`.
 */
export function residentMemoryCheckLine(input: {
  stamp: ResidentLogStamp;
  repositoryRoot: string;
  result: AgentMemoryCanonResult;
  conditions: ResidentLogConditions;
}): string {
  return `${JSON.stringify({
    ...input.stamp,
    repositoryRoot: input.repositoryRoot,
    memoryCheck: input.result,
    conditions: input.conditions,
  })}\n`;
}
