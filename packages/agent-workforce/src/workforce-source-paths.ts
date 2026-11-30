import { resolve } from "node:path";

import { capabilityRoot } from "@lervo/capabilities";
import { resolveProjectPaths } from "@lervo/project";
import { roleSourceDirectories } from "@lervo/roles";

import { state } from "./workforce-state-io.js";

/**
 * Every file or tree that agent and assignment listings read, so a caller can tell whether a new
 * listing could differ without reading them. Built-in roles are compiled in and need no path.
 */
export async function workforceSourcePaths(
  repositoryRoot: string,
): Promise<{ files: string[]; trees: string[] }> {
  const { base } = await state(repositoryRoot, { readOnly: true });
  return {
    files: [resolveProjectPaths(repositoryRoot).projectManifest, resolve(base, "agents.json")],
    trees: [
      resolve(base, "assignments"),
      resolve(repositoryRoot, ".lervo/roles"),
      capabilityRoot(repositoryRoot, "project"),
      capabilityRoot(repositoryRoot, "user"),
    ],
  };
}

/**
 * The file and the trees a listing of the project's agents with the roles it can hire reads: the
 * registry every worktree shares, and each checkout's role sources. It leaves out assignments,
 * whose leases renew often and change no agent, so a watcher of these wakes only when the listing
 * could differ.
 */
export async function agentListingSourcePaths(
  repositoryRoot: string,
): Promise<{ files: string[]; trees: string[] }> {
  const { base } = await state(repositoryRoot, { readOnly: true });
  return {
    files: [resolve(base, "agents.json")],
    trees: await roleSourceDirectories(repositoryRoot),
  };
}
