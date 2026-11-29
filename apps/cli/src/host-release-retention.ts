import { lstat, readdir, readlink, realpath, rm } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

import {
  readActivationJournal,
  readHostLinks,
  type HostActivationRecord,
} from "./host-cli-activation.js";
import type { HostUpgradeLayout } from "./host-upgrade-layout.js";

/**
 * ADR-0571 retention, bounded by ADR-0665: an install stays while an executable link, ADR-0488's
 * `current` pointer, the ADR-0575 follower runtime, a caller's pin, or the rollback window
 * references it; a download stays only for the release the links run. Only directory names this
 * layout creates are removed, and staging directories only while the host upgrade lock is held.
 */
const installDirectoryPattern = /^\d+\.\d+\.\d+-[a-f0-9]{12}$/u;
const downloadDirectoryPattern = /^v\d+\.\d+\.\d+-[a-f0-9]{12}$/u;
const stagingDirectoryPattern = /^\.staging-/u;

/** ADR-0665: the distinct installs the rollback window keeps, the active one and the one before. */
export const HOST_RETAINED_INSTALLS = 2;

/**
 * Both spellings of each parent: link targets and the `current` pointer are physical paths, while
 * the layout may be reached through a symbolic link such as a linked home directory.
 */
async function parentSpellings(parent: string): Promise<string[]> {
  const physical = await realpath(parent).catch(() => parent);
  return physical === parent ? [parent] : [parent, physical];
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
    [layout.installsDirectory, await parentSpellings(layout.installsDirectory)],
    [layout.downloadsDirectory, await parentSpellings(layout.downloadsDirectory)],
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

async function installsOf(
  layout: HostUpgradeLayout,
  paths: readonly (string | null)[],
): Promise<Set<string>> {
  const directories = await referencedReleaseDirectories(layout, paths);
  return new Set([...directories].filter((path) => dirname(path) === layout.installsDirectory));
}

function recordPaths(record: HostActivationRecord): (string | null)[] {
  return [
    ...record.links.flatMap((link) => [link.current, link.previous]),
    record.release?.installDirectory ?? null,
  ];
}

/**
 * ADR-0665: the installs that rollback by id still needs. From the newest record back, a record
 * that can still be undone (`active` or `pending`) keeps its installs while all of them together
 * stay within HOST_RETAINED_INSTALLS distinct installs; a `pending` record keeps its installs
 * regardless, because reconciling its crash may restore either side. A `restored` or `abandoned`
 * record has nothing to undo. Older records stay in the journal as history only.
 */
export async function rollbackWindowInstalls(
  layout: HostUpgradeLayout,
  journal: readonly HostActivationRecord[],
): Promise<Set<string>> {
  const kept = new Set<string>();
  for (const record of [...journal].reverse()) {
    if (record.outcome === "restored" || record.outcome === "abandoned") continue;
    const installs = await installsOf(layout, recordPaths(record));
    const union = new Set([...kept, ...installs]);
    if (record.outcome === "pending" || union.size <= HOST_RETAINED_INSTALLS)
      for (const install of installs) kept.add(install);
  }
  return kept;
}

/**
 * ADR-0665: rollback only moves links, so only the download of a release the links run now stays.
 */
async function currentDownloads(
  layout: HostUpgradeLayout,
  journal: readonly HostActivationRecord[],
  linkInstalls: ReadonlySet<string>,
): Promise<string[]> {
  const downloads: string[] = [];
  for (const record of journal) {
    if (record.release === undefined) continue;
    const [install] = await installsOf(layout, [record.release.installDirectory]);
    if (install !== undefined && linkInstalls.has(install))
      downloads.push(record.release.downloadDirectory);
  }
  return downloads;
}

/** Every release directory that must stay, given the caller's pins beside the links. */
export async function retainedReleaseDirectories(
  layout: HostUpgradeLayout,
  pinned: readonly (string | null)[],
): Promise<Set<string>> {
  const links = [...(await readHostLinks(layout)).values()];
  const journal = await readActivationJournal(layout);
  const referenced = await referencedReleaseDirectories(layout, [
    ...links,
    ...pinned,
    // ADR-0575: the install the follower service still runs until it hands over.
    await readlink(layout.follow.runtimePointer).catch(() => null),
    ...(await currentDownloads(layout, journal, await installsOf(layout, links))),
  ]);
  for (const install of await rollbackWindowInstalls(layout, journal)) referenced.add(install);
  return referenced;
}

/**
 * The release directory a rollback target lies in when retention removed it, so the rollback can
 * refuse before anything moves; null for a target outside the layout or one still installed.
 */
export async function prunedReleaseDirectory(
  layout: HostUpgradeLayout,
  target: string,
): Promise<string | null> {
  for (const directory of await installsOf(layout, [target]))
    if ((await lstat(directory).catch(() => null)) === null) return directory;
  return null;
}

/** Removes unreferenced release directories and leftover staging; call only under the lock. */
export async function pruneHostReleases(
  layout: HostUpgradeLayout,
  referenced: ReadonlySet<string>,
): Promise<string[]> {
  const removed: string[] = [];
  const prune = async (directory: string, pattern: RegExp) => {
    const names = await readdir(directory).catch(() => [] as string[]);
    for (const name of names) {
      const path = resolve(directory, name);
      const staging = stagingDirectoryPattern.test(name);
      if ((!pattern.test(name) && !staging) || referenced.has(path)) continue;
      await rm(path, { recursive: true, force: true });
      if (!staging) removed.push(path);
    }
  };
  await prune(layout.installsDirectory, installDirectoryPattern);
  await prune(layout.downloadsDirectory, downloadDirectoryPattern);
  return removed;
}
