import { listRegisteredRepositories } from "./registry.js";
import type {
  NodeFleetDesiredInstance,
  NodeFleetInstanceRegistration,
  NodeFleetOnboardingPlan,
} from "./types.js";

/**
 * ADR-0672: a registered Node moves to another checkout of the same project only when every
 * identity coordinate is unchanged and this host already knows the new root as that project's
 * checkout. Any other difference in root or Node identity stays a conflict.
 */
export function isNodeFleetCheckoutMove(
  current: NodeFleetInstanceRegistration,
  desired: NodeFleetDesiredInstance,
  registeredCheckoutRoot: string | null,
): boolean {
  return (
    current.projectId === desired.projectId &&
    current.nodeId === desired.nodeId &&
    current.repositoryIdentityHash === desired.repositoryIdentityHash &&
    current.serviceInstanceId === desired.serviceInstanceId &&
    current.serviceManager === desired.serviceManager &&
    current.repositoryRoot !== desired.repositoryRoot &&
    registeredCheckoutRoot === desired.repositoryRoot
  );
}

/**
 * Whether a registration for the desired project moves to the desired root. The host repository
 * registry is read only when the roots differ, so an unchanged Node never depends on it.
 */
export async function observeNodeFleetCheckoutMove(input: {
  repositoryRegistryPath: string;
  current: NodeFleetInstanceRegistration | null | undefined;
  desired: NodeFleetDesiredInstance;
}): Promise<boolean> {
  const { current, desired } = input;
  if (current == null || current.repositoryRoot === desired.repositoryRoot) return false;
  const registrations = await listRegisteredRepositories(input.repositoryRegistryPath);
  const checkout = registrations.find((entry) => entry.projectId === desired.projectId);
  return isNodeFleetCheckoutMove(current, desired, checkout?.repositoryRoot ?? null);
}

/**
 * Where the Node a plan replaces writes its health: the registered root's state on a move, since
 * the running Node still works there until the service transition stops it.
 */
export function nodeFleetPredecessorHealthPath(plan: NodeFleetOnboardingPlan): string {
  return plan.registry.reconciliation === "move" && plan.registry.current !== null
    ? plan.registry.current.healthPath
    : plan.desired.healthPath;
}

/** The repository root the running Node's configuration names before the plan applies. */
export function nodeFleetPredecessorRepositoryRoot(plan: NodeFleetOnboardingPlan): string {
  return plan.registry.reconciliation === "move" && plan.registry.current !== null
    ? plan.registry.current.repositoryRoot
    : plan.desired.repositoryRoot;
}
