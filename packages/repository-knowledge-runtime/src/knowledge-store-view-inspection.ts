// Read-only: which files convergence status reads. Under store authority convergence runs in the
// checkout's view, so its debt, parked sources, and verification state are the view's; a checkout
// without a registered view, or under repository authority, reads itself.
import { realpath } from "node:fs/promises";

import { resolveProjectPaths } from "@lervo/project";
import type { ProjectStorage } from "@lervo/project-storage";

import {
  knowledgeStoreViewLocation,
  readKnowledgeStoreViewRegistration,
} from "./knowledge-store-view-location.js";
import { readKnowledgeOwnerWriteRoute } from "./knowledge-write-route.js";

export async function knowledgeStoreViewInspectionStorage(
  storage: ProjectStorage,
): Promise<ProjectStorage> {
  const root = await realpath(storage.paths.repositoryRoot).catch(() => null);
  if (root === null) return storage;
  const location = knowledgeStoreViewLocation(root);
  if ((await readKnowledgeStoreViewRegistration(location)) === null) return storage;
  const route = await readKnowledgeOwnerWriteRoute(root).catch(() => null);
  return route?.route === "store"
    ? { ...storage, paths: resolveProjectPaths(location.viewRoot) }
    : storage;
}
