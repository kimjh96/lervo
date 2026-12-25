// The files one convergence assignment may write, by its role and by the plan it carries.
import {
  coalesceLeaseEntries,
  MAXIMUM_ASSIGNMENT_EXPECTED_PATHS,
  type WorkforceAgent,
} from "@lervo/agent-workforce";
import { loadRepositoryKnowledgePolicy } from "@lervo/repository-knowledge";
import { repositoryPathWithinScope } from "@lervo/work-controller";

import type { ConvergenceDelegation, ConvergenceWorkerRole } from "./delegation.js";
import { KnowledgeConvergenceRuntimeError } from "./failure.js";
import {
  missingConvergencePaths,
  writesOnlyGeneratedPublication,
  type LifecycleOperations,
} from "./lifecycle-plan-scope.js";
import { convergenceManagedKnowledgeRoots } from "./managed-knowledge-scope.js";

/**
 * ADR-0561: a writer applying an independently reviewed exact plan acts within the parent's
 * responsibility, because the reviewed plan carries its own exact path set. ADR-0927: so does a
 * writer whose plan changes only Lervo's generated files, some under a publication root outside
 * the managed roots. Every other writer stays inside the delegation's roots.
 */
export type ConvergenceWriteScope = "delegation_roots" | "reviewed_plan" | "generated_plan";

/** The scope a lifecycle plan is applied in. `paths` are the files it changes. */
export async function lifecycleWriteScope(input: {
  repositoryRoot: string;
  plan: LifecycleOperations;
  paths: string[];
  reviewed: boolean;
}): Promise<ConvergenceWriteScope> {
  if (input.reviewed) return "reviewed_plan";
  if (missingConvergencePaths(input.paths, []).length === 0) return "delegation_roots";
  const { publicationRoot } = await loadRepositoryKnowledgePolicy(input.repositoryRoot);
  return writesOnlyGeneratedPublication(input.plan, publicationRoot)
    ? "generated_plan"
    : "delegation_roots";
}

/**
 * The paths an assignment's agent answers for. An agent that acts within its parent's
 * responsibility is refused when one of its files is outside it.
 */
export function convergenceResponsibilityPaths(input: {
  role: ConvergenceWorkerRole;
  writeScope: ConvergenceWriteScope;
  delegation: ConvergenceDelegation;
  parent: WorkforceAgent;
  paths: string[];
}): string[] {
  const exactPlanWriter = input.role === "writer" && input.writeScope !== "delegation_roots";
  if ((input.role === "writer" || input.role === "integrator") && !exactPlanWriter)
    return [
      ...new Set([
        ...input.delegation.canonicalRoots,
        ...input.delegation.normalizationRoots,
        ...convergenceManagedKnowledgeRoots,
      ]),
    ].sort();
  const { responsibilityPaths } = input.parent;
  if (
    (input.role === "generator" || input.role === "reviewer" || exactPlanWriter) &&
    !input.paths.every((path) =>
      responsibilityPaths.some((scope) => repositoryPathWithinScope(path, scope)),
    )
  )
    throw new KnowledgeConvergenceRuntimeError("knowledge_authority_unavailable");
  return responsibilityPaths;
}

/**
 * The paths an assignment claims for the files it changes. A plan is applied whole, and one that
 * writes the generated knowledge of a repository changes more files than an assignment holds, so
 * past that bound folders inside the agent's responsibility stand for the files below them. The
 * claim only grows: the exact files stay with the plan, whose checks read them.
 * When no folders make them fit, the files are returned and the assignment's creation refuses them.
 */
export function convergenceLeasePaths(
  paths: readonly string[],
  responsibilityPaths: readonly string[],
): string[] {
  const files = [...new Set(paths)].sort();
  if (files.length <= MAXIMUM_ASSIGNMENT_EXPECTED_PATHS) return files;
  return (
    coalesceLeaseEntries({
      entries: files,
      limit: MAXIMUM_ASSIGNMENT_EXPECTED_PATHS,
      // Another holder below a chosen folder makes the claim wait, as it does for a file.
      isHeld: () => false,
      responsibilityPaths,
    }) ?? files
  );
}
