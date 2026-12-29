import type { DecisionComparisonPassResult } from "@lervo/repository-knowledge-runtime";

import type { ResidentLogConditions } from "./resident-log-conditions.js";
import type { ResidentLogStamp } from "./resident-log-stamp.js";

/**
 * One pass of the comparison of decision records (ADR-1065):
 * `{ at, pid, cliVersion, repositoryRoot, decisionComparison, conditions }`. It runs beside full
 * cycles, so it has a line of its own, and `decisionComparison` tells it from every other line.
 */
export function residentDecisionComparisonLine(input: {
  stamp: ResidentLogStamp;
  repositoryRoot: string;
  result: DecisionComparisonPassResult;
  conditions: ResidentLogConditions;
}): string {
  return `${JSON.stringify({
    ...input.stamp,
    repositoryRoot: input.repositoryRoot,
    decisionComparison: input.result,
    conditions: input.conditions,
  })}\n`;
}
