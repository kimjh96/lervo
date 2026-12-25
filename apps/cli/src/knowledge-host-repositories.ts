import { realpath } from "node:fs/promises";
import { resolve } from "node:path";

import {
  defaultNodeFleetRegistryPath,
  defaultRepositoryRegistryPath,
  listNodeFleetInstances,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

/** The repository roots a host registered, apart from the ones whose folder it cannot resolve. */
export interface HostRepositoryRootReading {
  roots: string[];
  /** Registered paths as written; their folder is away, so nothing in them was read. */
  unresolved: string[];
}

/**
 * Every repository root this host knows: the host repository registry plus registered Nodes.
 * An unreadable or unresolvable registry contributes nothing.
 */
export async function readHostRepositoryRoots(): Promise<HostRepositoryRootReading> {
  const roots = new Set<string>();
  // Path resolution can throw synchronously on an unsafe override.
  const registered = await Promise.resolve()
    .then(() => listRegisteredRepositories(defaultRepositoryRegistryPath()))
    .catch(() => []);
  for (const entry of registered) roots.add(entry.repositoryRoot);
  const nodes = await Promise.resolve()
    .then(() => listNodeFleetInstances(defaultNodeFleetRegistryPath()))
    .catch(() => []);
  for (const node of nodes) roots.add(node.repositoryRoot);
  const resolved = await Promise.all(
    [...roots].map(async (root) => ({
      root,
      path: await realpath(resolve(root)).catch(() => null),
    })),
  );
  return {
    roots: [...new Set(resolved.flatMap(({ path }) => (path === null ? [] : [path])))].sort(),
    unresolved: resolved.flatMap(({ root, path }) => (path === null ? [root] : [])).sort(),
  };
}

/** The roots whose folder is there; a caller that judges a host also names the unresolved ones. */
export async function hostRepositoryRoots(): Promise<string[]> {
  return (await readHostRepositoryRoots()).roots;
}
