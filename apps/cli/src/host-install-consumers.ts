import { lstat, readdir, readlink } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import type { HostActivationRecord } from "./host-cli-activation.js";
import { observeHostProcesses, type HostProcess } from "./host-process-observation.js";
import {
  installDirectoryPattern,
  installsOf,
  pathSpellings,
  recordPaths,
} from "./host-release-directories.js";
import type { HostUpgradeLayout } from "./host-upgrade-layout.js";
import { childReferences } from "./node-runtime-reference-text.js";
import { collectRuntimeServiceReferences } from "./node-runtime-service-references.js";

/**
 * ADR-0665: what may still run an install. Node resolves a link to the physical install, and the
 * Agent SDK loads lazily from its `node_modules`, so a process started before a switch keeps
 * needing the install it started on. `serviceInstalls` are install directory names that a Lervo
 * service definition, drop-in, or configuration names.
 */
export interface InstallConsumers {
  processes: HostProcess[];
  serviceInstalls: string[];
}

/** Observes consumers; throwing means retention cannot tell and keeps every install. */
export type InspectInstallConsumers = (layout: HostUpgradeLayout) => Promise<InstallConsumers>;

/** Clock skew between a link switch, a process start, and second-precision `ps` times. */
const START_MARGIN_MILLISECONDS = 120_000;

interface EntryLink {
  path: string;
  /** Whether the activation journal records every switch of this link. */
  journaled: boolean;
}

function entryLinks(layout: HostUpgradeLayout): EntryLink[] {
  return [
    { path: resolve(layout.binDirectory, "lervo"), journaled: true },
    { path: resolve(layout.binDirectory, "lervo-node"), journaled: true },
    // ADR-0488's pointer, which Node configurations name, and the ADR-0575 follower runtime.
    { path: resolve(layout.cliDirectory, "current"), journaled: false },
    { path: layout.follow.runtimePointer, journaled: false },
  ];
}

function mentions(text: string, path: string): boolean {
  let start = text.indexOf(path);
  while (start >= 0) {
    const next = text[start + path.length];
    if (next === undefined || !/[\w.-]/u.test(next)) return true;
    start = text.indexOf(path, start + 1);
  }
  return false;
}

async function mentionsLink(command: string, link: string): Promise<boolean> {
  for (const directory of await pathSpellings(dirname(link)))
    if (mentions(command, `${directory}/${basename(link)}`)) return true;
  return false;
}

/** Every install that already existed when a process started, for when nothing narrows it. */
async function installsCreatedBy(layout: HostUpgradeLayout, time: number): Promise<Set<string>> {
  const installs = new Set<string>();
  const names = await readdir(layout.installsDirectory).catch(() => [] as string[]);
  for (const name of names) {
    if (!installDirectoryPattern.test(name)) continue;
    const path = resolve(layout.installsDirectory, name);
    const metadata = await lstat(path).catch(() => null);
    if (metadata === null) continue;
    const birth = metadata.birthtimeMs > 0 ? metadata.birthtimeMs : Number.POSITIVE_INFINITY;
    if (Math.min(birth, metadata.mtimeMs, metadata.ctimeMs) <= time) installs.add(path);
  }
  return installs;
}

/**
 * The installs a journaled link named around `startedAt`: both sides of the last record before it
 * and of every record within the margin. Null when the journal cannot tell: the process predates
 * the journal, the link moved after its newest record, or that record was abandoned.
 */
async function journaledInstallsAt(
  layout: HostUpgradeLayout,
  journal: readonly HostActivationRecord[],
  startedAt: number,
  switchedAt: number | null,
): Promise<Set<string> | null> {
  const timed = journal.map((record) => ({ record, at: Date.parse(record.activatedAt) }));
  const newest = timed.at(-1);
  if (
    newest === undefined ||
    (switchedAt !== null && newest.at < switchedAt - START_MARGIN_MILLISECONDS)
  )
    return null;
  const before = timed.filter((entry) => entry.at <= startedAt + START_MARGIN_MILLISECONDS);
  const last = before.at(-1);
  if (last === undefined || last.record.outcome === "abandoned") return null;
  const near = timed.filter(
    (entry) => Math.abs(entry.at - startedAt) <= START_MARGIN_MILLISECONDS || entry === last,
  );
  return installsOf(
    layout,
    near.flatMap((entry) => recordPaths(entry.record)),
  );
}

async function linkStartedInstalls(
  layout: HostUpgradeLayout,
  journal: readonly HostActivationRecord[],
  consumer: HostProcess,
  link: EntryLink,
): Promise<Set<string>> {
  const metadata = await lstat(link.path).catch(() => null);
  const switchedAt = metadata?.isSymbolicLink() === true ? metadata.mtimeMs : null;
  const { startedAt } = consumer;
  if (startedAt === null) return installsCreatedBy(layout, Number.POSITIVE_INFINITY);
  if (switchedAt !== null && startedAt >= switchedAt + START_MARGIN_MILLISECONDS)
    return installsOf(layout, [await readlink(link.path).catch(() => null)]);
  const narrowed = link.journaled
    ? await journaledInstallsAt(layout, journal, startedAt, switchedAt)
    : null;
  return narrowed ?? installsCreatedBy(layout, startedAt + START_MARGIN_MILLISECONDS);
}

/**
 * ADR-0665: every install a live process or a service may still run. A process that names an
 * install path, or has one open or mapped, keeps it. A process started through a link keeps what
 * the link named when it started: its target now when it started after the last switch, else what
 * the journal names around its start, else every install that existed by then.
 */
export async function consumedInstalls(
  layout: HostUpgradeLayout,
  journal: readonly HostActivationRecord[],
  consumers: InstallConsumers,
): Promise<Set<string>> {
  const kept = new Set(
    consumers.serviceInstalls.map((name) => resolve(layout.installsDirectory, name)),
  );
  const spellings = await pathSpellings(layout.installsDirectory);
  const links = entryLinks(layout);
  for (const consumer of consumers.processes) {
    for (const text of [consumer.command, ...consumer.files])
      for (const spelling of spellings)
        for (const name of childReferences(
          text,
          spelling,
          process.platform,
          installDirectoryPattern,
        ))
          kept.add(resolve(layout.installsDirectory, name));
    for (const link of links)
      if (await mentionsLink(consumer.command, link.path))
        for (const install of await linkStartedInstalls(layout, journal, consumer, link))
          kept.add(install);
  }
  return kept;
}

/** The production inspector: `ps` with open files, and every rendered Lervo service. */
export function hostInstallConsumers(
  homeDirectory: string,
  platform: NodeJS.Platform,
): InspectInstallConsumers {
  return async (layout) => {
    const processes = await observeHostProcesses(platform);
    const names = new Set<string>();
    for (const spelling of await pathSpellings(layout.installsDirectory))
      await collectRuntimeServiceReferences(
        homeDirectory,
        platform,
        spelling,
        names,
        installDirectoryPattern,
      );
    return { processes, serviceInstalls: [...names] };
  };
}
