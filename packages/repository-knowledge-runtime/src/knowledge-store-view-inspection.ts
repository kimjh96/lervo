// Read-only: which files convergence and freshness readers read. Under store authority both stages
// run in the checkout's view, so their debt, parked sources, verification state, and freshness
// candidates are the view's; a checkout without a registered view, or under repository authority,
// reads itself.
import { realpath } from "node:fs/promises";

import { resolveProjectPaths } from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";

import {
  knowledgeStoreViewLocation,
  readKnowledgeStoreViewRegistration,
} from "./knowledge-store-view-location.js";
import { readKnowledgeOwnerWriteRoute } from "./knowledge-write-route.js";

/** The root whose `.lervo/state` the stages that run in the view write; `root` otherwise. */
export async function knowledgeStoreViewInspectionRoot(root: string): Promise<string> {
  const checkout = await realpath(root).catch(() => null);
  if (checkout === null) return root;
  const location = knowledgeStoreViewLocation(checkout);
  if ((await readKnowledgeStoreViewRegistration(location)) === null) return root;
  const route = await readKnowledgeOwnerWriteRoute(checkout).catch(() => null);
  return route?.route === "store" ? location.viewRoot : root;
}

export async function knowledgeStoreViewInspectionStorage(
  storage: ProjectStorage,
): Promise<ProjectStorage> {
  const root = await knowledgeStoreViewInspectionRoot(storage.paths.repositoryRoot);
  return root === storage.paths.repositoryRoot
    ? storage
    : { ...storage, paths: resolveProjectPaths(root) };
}
