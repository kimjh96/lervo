import type { AgentMemoryGroundResult } from "@lervo/repository-knowledge-runtime";

import type { ResidentLogConditions } from "./resident-log-conditions.js";
import type { ResidentLogStamp } from "./resident-log-stamp.js";

/**
 * One pass of the judgment of memory whose ground moved (ADR-1071):
 * `{ at, pid, cliVersion, repositoryRoot, memoryGround, conditions }`. It runs beside full cycles, so
 * it has a line of its own, and `memoryGround` tells it from every other line.
 */
export function residentMemoryGroundLine(input: {
  stamp: ResidentLogStamp;
  repositoryRoot: string;
  result: AgentMemoryGroundResult;
  conditions: ResidentLogConditions;
}): string {
  return `${JSON.stringify({
    ...input.stamp,
    repositoryRoot: input.repositoryRoot,
    memoryGround: input.result,
    conditions: input.conditions,
  })}\n`;
}
