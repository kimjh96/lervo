import { lstat, readdir, readlink, rm } from "node:fs/promises";
import { resolve } from "node:path";

import {
  readActivationJournal,
  readHostLinks,
  type HostActivationRecord,
} from "./host-cli-activation.js";
import {
  consumedInstalls,
  type InspectInstallConsumers,
  type InstallConsumer,
} from "./host-install-consumers.js";
import type { ReadProcessTable } from "./host-process-observation.js";
import {
  downloadDirectoryPattern,
  installDirectoryPattern,
  installsOf,
  recordPaths,
  referencedReleaseDirectories,
} from "./host-release-directories.js";
import { skippedInstalls, type HostInstallRetention } from "./host-retention-report.js";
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

/** Every release directory that must stay before consumers are asked: links, pins, the window. */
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

/**
 * Removes unreferenced release directories and leftover staging; call only under the lock. Right
 * before each install goes, `stillUsed` probes it again, so a process that started using it since
 * the scan keeps it. The first removal that fails stops the run, which reports what went before.
 */
export async function pruneHostReleases(
  layout: HostUpgradeLayout,
  referenced: ReadonlySet<string>,
  stillUsed: (install: string) => Promise<boolean> = async () => false,
): Promise<{ removed: string[]; failed: unknown }> {
  const removed: string[] = [];
  const prune = async (directory: string, pattern: RegExp, probe: boolean) => {
    const names = await readdir(directory).catch(() => [] as string[]);
    for (const name of names) {
      const path = resolve(directory, name);
      const staging = stagingDirectoryPattern.test(name);
      if ((!pattern.test(name) && !staging) || referenced.has(path)) continue;
      if (probe && !staging && (await stillUsed(path))) continue;
      await rm(path, { recursive: true, force: true });
      if (!staging) removed.push(path);
    }
  };
  try {
    await prune(layout.installsDirectory, installDirectoryPattern, true);
    await prune(layout.downloadsDirectory, downloadDirectoryPattern, false);
  } catch (error) {
    return { removed, failed: error };
  }
  return { removed, failed: null };
}

async function existingInstalls(layout: HostUpgradeLayout): Promise<string[]> {
  const names = await readdir(layout.installsDirectory).catch(() => [] as string[]);
  return names
    .filter((name) => installDirectoryPattern.test(name))
    .map((name) => resolve(layout.installsDirectory, name));
}

/** How install retention reads consumers: one shared snapshot, and fresh ones for re-checks. */
export interface InstallConsumerProbe {
  inspect: InspectInstallConsumers;
  snapshot: ReadProcessTable;
  fresh: ReadProcessTable;
}

/**
 * ADR-0665: one install retention run under the host upgrade lock. When nothing beyond the links,
 * pins, and rollback window is installed, no process is inspected. Consumers that cannot be
 * observed keep every install; any failure is reported, never thrown.
 */
export async function retainHostInstalls(
  layout: HostUpgradeLayout,
  pinned: readonly (string | null)[],
  probe: InstallConsumerProbe,
): Promise<HostInstallRetention> {
  let referenced: Set<string>;
  try {
    referenced = await retainedReleaseDirectories(layout, pinned);
  } catch (error) {
    return skippedInstalls(error);
  }
  const candidates = (await existingInstalls(layout)).filter((path) => !referenced.has(path));
  const kept: InstallConsumer[] = [];
  if (candidates.length > 0)
    try {
      const consumers = await consumedInstalls(layout, await probe.inspect(layout, probe.snapshot));
      for (const consumer of consumers)
        if (candidates.includes(consumer.installDirectory)) kept.push(consumer);
    } catch (error) {
      return skippedInstalls(error, [], "references_unavailable");
    }
  for (const consumer of kept) referenced.add(consumer.installDirectory);
  let unexplained = 0;
  const stillUsed = async (install: string) => {
    try {
      const now = await consumedInstalls(layout, await probe.inspect(layout, probe.fresh));
      const users = now.filter((consumer) => consumer.installDirectory === install);
      kept.push(...users);
      return users.length > 0;
    } catch {
      unexplained += 1;
      return true;
    }
  };
  const { removed, failed } = await pruneHostReleases(layout, referenced, stillUsed);
  if (failed !== null) return skippedInstalls(failed, removed, "removal_failed");
  return {
    status: "ran",
    removed,
    remaining: (await existingInstalls(layout)).length,
    bound: HOST_RETAINED_INSTALLS,
    keptForConsumers: kept,
    unexplained,
  };
}
