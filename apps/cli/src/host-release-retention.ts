import { lstat, readdir, readlink, rm } from "node:fs/promises";
import { resolve } from "node:path";

import {
  readActivationJournal,
  readHostLinks,
  type HostActivationRecord,
} from "./host-cli-activation.js";
import { consumedInstalls, type InstallConsumers } from "./host-install-consumers.js";
import {
  downloadDirectoryPattern,
  installDirectoryPattern,
  installsOf,
  recordPaths,
  referencedReleaseDirectories,
} from "./host-release-directories.js";
import { retentionSkipReason, type HostInstallRetention } from "./host-retention-report.js";
import type { HostUpgradeLayout } from "./host-upgrade-layout.js";

export { referencedReleaseDirectories } from "./host-release-directories.js";

/**
 * ADR-0571 retention, bounded by ADR-0665: an install stays while an executable link, ADR-0488's
 * `current` pointer, the ADR-0575 follower runtime, a caller's pin, a live process or service, or
 * the rollback window references it; a download stays only for the release the links run. Only
 * directory names this layout creates are removed, and staging directories only while the host
 * upgrade lock is held.
 */
const stagingDirectoryPattern = /^\.staging-/u;

/** ADR-0665: the distinct installs the rollback window keeps, the active one and the one before. */
export const HOST_RETAINED_INSTALLS = 2;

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

/** Every release directory that must stay, and the installs only consumers keep. */
export async function retainedReleaseDirectories(
  layout: HostUpgradeLayout,
  pinned: readonly (string | null)[],
  consumers: InstallConsumers,
): Promise<{ referenced: Set<string>; consumed: Set<string> }> {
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
  const consumed = new Set<string>();
  for (const install of await consumedInstalls(layout, journal, consumers))
    if (!referenced.has(install) && (await lstat(install).catch(() => null)) !== null)
      consumed.add(install);
  for (const install of consumed) referenced.add(install);
  return { referenced, consumed };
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

/**
 * Removes unreferenced release directories and leftover staging; call only under the lock. The
 * first removal that fails stops the run, which reports what it removed before.
 */
export async function pruneHostReleases(
  layout: HostUpgradeLayout,
  referenced: ReadonlySet<string>,
): Promise<{ removed: string[]; failed: boolean }> {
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
  try {
    await prune(layout.installsDirectory, installDirectoryPattern);
    await prune(layout.downloadsDirectory, downloadDirectoryPattern);
  } catch {
    return { removed, failed: true };
  }
  return { removed, failed: false };
}

async function installCount(layout: HostUpgradeLayout): Promise<number> {
  const names = await readdir(layout.installsDirectory).catch(() => [] as string[]);
  return names.filter((name) => installDirectoryPattern.test(name)).length;
}

/**
 * ADR-0665: one install retention run under the host upgrade lock. Consumers that cannot be
 * observed keep every install; any failure is reported, never thrown.
 */
export async function retainHostInstalls(
  layout: HostUpgradeLayout,
  pinned: readonly (string | null)[],
  inspect: () => Promise<InstallConsumers>,
): Promise<HostInstallRetention> {
  let consumers: InstallConsumers;
  try {
    consumers = await inspect();
  } catch {
    return { status: "skipped", reason: "references_unavailable", removed: [] };
  }
  let retained;
  try {
    retained = await retainedReleaseDirectories(layout, pinned, consumers);
  } catch (error) {
    return { status: "skipped", reason: retentionSkipReason(error), removed: [] };
  }
  const { removed, failed } = await pruneHostReleases(layout, retained.referenced);
  if (failed) return { status: "skipped", reason: "removal_failed", removed };
  return {
    status: "ran",
    removed,
    remaining: await installCount(layout),
    bound: HOST_RETAINED_INSTALLS,
    keptForConsumers: retained.consumed.size,
  };
}
