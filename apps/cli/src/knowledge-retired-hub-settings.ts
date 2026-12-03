import { lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, resolve } from "node:path";

import { loadProjectManifest } from "@lervo/project";
import { defaultRepositoryRegistryPath } from "@lervo/repository-registry";

/**
 * Directories that held per-project Node material before ADR-0694 (`<projectId>/config.json`
 * and `<projectId>/secrets/hub-sync.token`): beside the user state directory, and on Linux also
 * `$XDG_CONFIG_HOME/lervo/nodes` (default `~/.config/lervo/nodes`).
 */
export function projectNodeDirectories(environment: NodeJS.ProcessEnv = process.env): string[] {
  const directories: string[] = [];
  try {
    directories.push(resolve(dirname(defaultRepositoryRegistryPath(environment)), "nodes"));
  } catch {
    // An unsafe state directory override contributes nothing.
  }
  if (process.platform === "linux") {
    const config = environment.XDG_CONFIG_HOME;
    directories.push(
      resolve(
        config !== undefined && isAbsolute(config) ? config : resolve(homedir(), ".config"),
        "lervo",
        "nodes",
      ),
    );
  }
  return [...new Set(directories)];
}

const RETIRED_FILES = [["config.json"], ["secrets", "hub-sync.token"]] as const;

async function present(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

/**
 * ADR-0694: the Hub settings an earlier release left on this host for this checkout's project.
 * Lervo never reads them for a connection and never deletes them; continuity reports them once as
 * `hub_settings_unused`, so the operator can back them up and remove them.
 */
export async function retiredHubSettings(
  repositoryRoot: string,
  nodeDirectories: readonly string[] = projectNodeDirectories(),
): Promise<string[]> {
  const projectId = await loadProjectManifest(repositoryRoot).then(
    (manifest) => manifest.projectId,
    () => null,
  );
  if (projectId === null) return [];
  const found: string[] = [];
  for (const base of nodeDirectories)
    for (const parts of RETIRED_FILES) {
      const path = resolve(base, projectId, ...parts);
      if (await present(path)) found.push(path);
    }
  return found;
}
