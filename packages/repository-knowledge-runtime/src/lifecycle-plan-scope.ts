import { replacesOnlyLervoBytes, type PlannedWrites } from "@lervo/repository-knowledge";

import { pathWithinConvergenceRoots } from "./delegation.js";
import {
  convergenceManagedKnowledgePath,
  rebuildableKnowledgePath,
} from "./managed-knowledge-scope.js";

export type LifecycleOperations = {
  operations: ReadonlyArray<{
    path: string;
    action: string;
    destinationPath?: string;
    ownership?: string;
    replacesLervoBytes?: true;
    expectedCurrentHash?: string;
    desiredHash?: string;
  }>;
};

export function lifecycleChangedPaths(plan: LifecycleOperations): string[] {
  return [
    ...new Set(
      plan.operations
        .filter((operation) => operation.action !== "unchanged")
        .flatMap((operation) =>
          operation.destinationPath === undefined
            ? [operation.path]
            : [operation.path, operation.destinationPath],
        ),
    ),
  ].sort();
}

/** What the plan leaves at every path `lifecycleChangedPaths` names. */
export function lifecyclePlannedWrites(plan: LifecycleOperations): PlannedWrites {
  const writes = new Map<string, string | null>(
    lifecycleChangedPaths(plan).map((path) => [path, null]),
  );
  for (const { path, action, destinationPath, ...operation } of plan.operations) {
    if (action === "unchanged" || action === "delete") continue;
    // A moved file keeps its bytes, unless the move also rewrites them.
    const written = action === "move" ? operation.expectedCurrentHash : operation.desiredHash;
    if (written === undefined) throw new Error(`The plan does not say what it writes to ${path}.`);
    writes.set(destinationPath ?? path, written);
  }
  return writes;
}

/**
 * Whether Lervo can rebuild everything the plan changes: each change creates a rebuildable output,
 * or replaces or deletes one whose bytes the plan knows as Lervo's own (ADR-0933).
 */
export function changesOnlyRebuildableBytes(plan: LifecycleOperations): boolean {
  return plan.operations
    .filter((operation) => operation.action !== "unchanged")
    .every(
      (operation) => rebuildableKnowledgePath(operation.path) && replacesOnlyLervoBytes(operation),
    );
}

/** The exact plan is atomic: every path it changes outside the given roots, destinations included. */
export function missingLifecyclePaths(
  plan: LifecycleOperations,
  roots: readonly string[],
): string[] {
  return missingConvergencePaths(lifecycleChangedPaths(plan), roots);
}

export function missingConvergencePaths(paths: string[], roots: readonly string[]): string[] {
  return paths.filter(
    (path) =>
      !convergenceManagedKnowledgePath(path) && !pathWithinConvergenceRoots(path, [...roots]),
  );
}

/**
 * ADR-0927: whether every file the plan changes is Lervo's own generated one, in the managed roots
 * or under the publication root the policy names. That root may hold a person's documents too, so
 * whose file each operation writes allows the plan, and the folder itself grants nothing.
 */
export function writesOnlyGeneratedPublication(
  plan: LifecycleOperations,
  publicationRoot: string,
): boolean {
  const folder = publicationRoot === "." ? "" : `${publicationRoot}/`;
  return plan.operations.every(
    ({ path, action, ownership }) =>
      action === "unchanged" ||
      (ownership === "lervo_generated" &&
        (convergenceManagedKnowledgePath(path) || path.startsWith(folder))),
  );
}

/**
 * AGENTS.md invariant 5: the paths whose user-owned bytes a plan overwrites. A user file it
 * updates or deletes, and a moved document whose bytes it rewrites, count; a user file it creates
 * where none existed, a byte-preserving move, a Lervo-generated file, and a Lervo-managed block do
 * not.
 */
export function lifecycleUserContentPaths(plan: LifecycleOperations): string[] {
  return [
    ...new Set(
      plan.operations
        .filter(
          (operation) =>
            (operation.ownership === "user" &&
              operation.action !== "unchanged" &&
              operation.action !== "create") ||
            operation.action === "move_update",
        )
        .flatMap((operation) =>
          operation.destinationPath === undefined
            ? [operation.path]
            : [operation.path, operation.destinationPath],
        ),
    ),
  ].sort();
}

/**
 * ADR-0561 with invariant 5: user-owned bytes a reviewed plan would rewrite outside the roots the
 * owner delegated. Lervo never applies such a plan on its own.
 */
export function userContentOutsideRoots(
  plan: LifecycleOperations,
  roots: readonly string[],
): string[] {
  return missingConvergencePaths(lifecycleUserContentPaths(plan), roots);
}
