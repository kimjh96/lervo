import { realpath } from "node:fs/promises";
import { resolve } from "node:path";

import {
  defaultNodeFleetRegistryPath,
  defaultRepositoryRegistryPath,
  listNodeFleetInstances,
  listRegisteredRepositories,
} from "@lervo/repository-registry";

import { errorCode } from "./command-error-output.js";

/** A registered path that did not resolve, so nothing in it was read. */
export interface UnresolvedRepositoryRoot {
  /** The path as it was registered. */
  root: string;
  /** What the file system answered: `ENOENT` when the folder is not there, else why it is unknown. */
  code: string;
}

/** The repository roots a host registered, apart from the ones whose folder it cannot resolve. */
export interface HostRepositoryRootReading {
  roots: string[];
  unresolved: UnresolvedRepositoryRoot[];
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
      ...(await realpath(resolve(root)).then(
        (path) => ({ path, code: null }),
        (error: unknown) => ({ path: null, code: errorCode(error) }),
      )),
    })),
  );
  return {
    roots: [...new Set(resolved.flatMap(({ path }) => (path === null ? [] : [path])))].sort(),
    unresolved: resolved
      .flatMap(({ root, code }) => (code === null ? [] : [{ root, code }]))
      .sort((left, right) => (left.root < right.root ? -1 : 1)),
  };
}

/** The roots whose folder resolved; a caller that judges a host also names the unresolved ones. */
export async function hostRepositoryRoots(): Promise<string[]> {
  return (await readHostRepositoryRoots()).roots;
}
