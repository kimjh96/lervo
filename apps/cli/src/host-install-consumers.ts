import { readdir } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";

import { runningCliInstallRoot } from "./cli-install-pointer.js";
import {
  observeHostProcesses,
  type HostProcess,
  type ReadProcessTable,
} from "./host-process-observation.js";
import { installDirectoryPattern, pathSpellings } from "./host-release-directories.js";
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

/** Observes consumers from one process snapshot; throwing means retention keeps every install. */
export type InspectInstallConsumers = (
  layout: HostUpgradeLayout,
  readTable: ReadProcessTable,
) => Promise<InstallConsumers>;

/**
 * One install a consumer keeps. `evidence` is `named` when the process names the install or has it
 * open or mapped, `unproven` when it runs through a Lervo link and shows no install at all, so it
 * keeps every install, and `service` for a service definition (`pid` null).
 */
export interface InstallConsumer {
  installDirectory: string;
  pid: number | null;
  process: string;
  evidence: "named" | "unproven" | "service";
}

function entryLinks(layout: HostUpgradeLayout): string[] {
  return [
    resolve(layout.binDirectory, "lervo"),
    resolve(layout.binDirectory, "lervo-node"),
    // ADR-0488's pointer, which Node configurations name, and the ADR-0575 follower runtime.
    resolve(layout.cliDirectory, "current"),
    layout.follow.runtimePointer,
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

async function runsThroughLink(command: string, links: readonly string[]): Promise<boolean> {
  for (const link of links)
    for (const directory of await pathSpellings(dirname(link)))
      if (mentions(command, `${directory}/${basename(link)}`)) return true;
  return false;
}

/**
 * A short label for a process: the program and the plain words of its command, never a flag value,
 * so the report names `node bin.js host upgrade` without carrying arguments that may be secret.
 */
export function processLabel(command: string): string {
  const words: string[] = [];
  for (const token of command.trim().split(/\s+/u)) {
    if (token.startsWith("-") || words.length === 5) break;
    const word = token.includes("/") ? basename(token) : token;
    if (/^[A-Za-z][\w.-]{0,40}$/u.test(word)) words.push(word);
  }
  return words.join(" ");
}

async function existingInstalls(layout: HostUpgradeLayout): Promise<string[]> {
  const names = await readdir(layout.installsDirectory).catch(() => [] as string[]);
  return names
    .filter((name) => installDirectoryPattern.test(name))
    .map((name) => resolve(layout.installsDirectory, name));
}

/**
 * ADR-0665: every install a live process or a service may still run, from direct evidence only. A
 * process keeps an install its command names or that it has open or mapped. One that runs through
 * a Lervo link but shows no install keeps every install, because when it started is not trusted:
 * `ps` start times jump on WSL2 after the host sleeps.
 */
export async function consumedInstalls(
  layout: HostUpgradeLayout,
  consumers: InstallConsumers,
): Promise<InstallConsumer[]> {
  const kept: InstallConsumer[] = consumers.serviceInstalls.map((name) => ({
    installDirectory: resolve(layout.installsDirectory, name),
    pid: null,
    process: "service definition",
    evidence: "service",
  }));
  const spellings = await pathSpellings(layout.installsDirectory);
  const links = entryLinks(layout);
  for (const consumer of consumers.processes) {
    const named = new Set<string>();
    for (const text of [consumer.command, ...consumer.files])
      for (const spelling of spellings)
        for (const name of childReferences(
          text,
          spelling,
          process.platform,
          installDirectoryPattern,
        ))
          named.add(resolve(layout.installsDirectory, name));
    const label = processLabel(consumer.command);
    const unproven = named.size === 0 && (await runsThroughLink(consumer.command, links));
    const installs = unproven ? await existingInstalls(layout) : [...named];
    for (const installDirectory of installs)
      kept.push({
        installDirectory,
        pid: consumer.pid,
        process: label,
        evidence: unproven ? "unproven" : "named",
      });
  }
  return kept;
}

/**
 * The production inspector: open and mapped files of the snapshot's processes, and every
 * rendered Lervo service. This process's own install is its evidence, so retention running inside
 * a Lervo process never counts itself as unproven.
 */
export function hostInstallConsumers(
  homeDirectory: string,
  platform: NodeJS.Platform,
): InspectInstallConsumers {
  return async (layout, readTable) => {
    const processes = await observeHostProcesses(platform, readTable);
    const own = await runningCliInstallRoot();
    for (const entry of processes)
      if (entry.pid === process.pid && own !== null) entry.files = [own];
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
