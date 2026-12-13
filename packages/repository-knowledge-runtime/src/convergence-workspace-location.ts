// Where convergence provisions its private checkouts, and so where retention looks for them. Under
// `repository` authority convergence runs in the checkout; under `store` authority it runs in the
// checkout's view, so its checkouts sit under the view's state (knowledge-store.md "Convergence
// under store authority"). Provisioning and retention read the same path from here, so a checkout
// convergence made is always one retention can retire.
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";

import { knowledgeStoreViewLocation } from "./knowledge-store-view-location.js";

const CONVERGENCE_WORKSPACES_DIRECTORY = ".lervo/state/knowledge/convergence-workspaces";

/** The checkout one lease of an assignment works in, under the root convergence runs in. */
export function convergenceWorkspacePath(
  root: string,
  assignmentId: string,
  leaseGeneration: number,
  kind: string,
): string {
  return resolve(
    root,
    CONVERGENCE_WORKSPACES_DIRECTORY,
    assignmentId,
    `lease-${leaseGeneration}`,
    kind,
  );
}

/**
 * Every root convergence for `checkoutRoot` runs in: the checkout itself and its view. The view
 * counts whether or not it is registered now, because a view removed and rebuilt leaves the
 * records of the checkouts it held.
 */
export async function convergenceRunRoots(checkoutRoot: string): Promise<string[]> {
  const real = await realpath(checkoutRoot).catch(() => checkoutRoot);
  return [checkoutRoot, knowledgeStoreViewLocation(real).viewRoot];
}
