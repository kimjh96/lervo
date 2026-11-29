import { realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import type { HostActivationRecord } from "./host-cli-activation.js";
import type { HostUpgradeLayout } from "./host-upgrade-layout.js";

/** ADR-0571 directory names: `<version>-<commit12>` installs and `v<version>-<commit12>` downloads. */
export const installDirectoryPattern = /^\d+\.\d+\.\d+-[a-f0-9]{12}$/u;
export const downloadDirectoryPattern = /^v\d+\.\d+\.\d+-[a-f0-9]{12}$/u;

/**
 * Both spellings of a directory: link targets and the `current` pointer are physical paths, while
 * the layout may be reached through a symbolic link such as a linked home directory.
 */
export async function pathSpellings(path: string): Promise<string[]> {
  const physical = await realpath(path).catch(() => path);
  return physical === path ? [path] : [path, physical];
}

function childOf(parent: string, path: string): string | null {
  const inner = relative(parent, path);
  if (inner === "" || inner === ".." || inner.startsWith(`..${sep}`) || isAbsolute(inner))
    return null;
  return inner.split(sep)[0] ?? null;
}

/** The layout's own release directories that the given paths lie in. */
export async function referencedReleaseDirectories(
  layout: HostUpgradeLayout,
  paths: readonly (string | null)[],
): Promise<Set<string>> {
  const parents = [
    [layout.installsDirectory, await pathSpellings(layout.installsDirectory)],
    [layout.downloadsDirectory, await pathSpellings(layout.downloadsDirectory)],
  ] as const;
  const referenced = new Set<string>();
  for (const path of paths) {
    if (path === null) continue;
    for (const [parent, spellings] of parents)
      for (const spelling of spellings) {
        const child = childOf(spelling, path);
        if (child !== null) referenced.add(resolve(parent, child));
      }
  }
  return referenced;
}

/** The install directories, in the layout's spelling, that the given paths lie in. */
export async function installsOf(
  layout: HostUpgradeLayout,
  paths: readonly (string | null)[],
): Promise<Set<string>> {
  const directories = await referencedReleaseDirectories(layout, paths);
  return new Set([...directories].filter((path) => dirname(path) === layout.installsDirectory));
}

/** Every path one activation record names: both sides of each link and its install. */
export function recordPaths(record: HostActivationRecord): (string | null)[] {
  return [
    ...record.links.flatMap((link) => [link.current, link.previous]),
    record.release?.installDirectory ?? null,
  ];
}
