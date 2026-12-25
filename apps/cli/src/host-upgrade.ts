import { randomBytes } from "node:crypto";
import { delimiter, resolve } from "node:path";
import { lstat } from "node:fs/promises";

import {
  inspectHostLinks,
  packageLinkTargets,
  readActivationJournal,
  readHostLinks,
  withHostUpgradeLock,
  type HostActivationRecord,
  type HostLinkChange,
  type HostLinkState,
} from "./host-cli-activation.js";
import {
  installedPackageRoot,
  installReleasePackage,
  releaseInstallDirectory,
  type HostCliInstaller,
} from "./host-cli-install.js";
import { intakeVerifiedRelease, readPublishedRelease } from "./host-release-intake.js";
import {
  activateLinks,
  reconcilePendingActivations,
  type HostCliProbes,
} from "./host-link-activation.js";
import type { InspectInstallConsumers } from "./host-install-consumers.js";
import type { HostLedgerFoldReport, KeepHostLedgerFolds } from "./host-ledger-folds.js";
import { sharedProcessTable, type ReadProcessTable } from "./host-process-observation.js";
import { retainHostInstalls } from "./host-release-retention.js";
import {
  retentionDetail,
  skippedInstalls,
  type HostInstallRetention,
  type HostRetentionReport,
  type HostRuntimeRetention,
} from "./host-retention-report.js";
import type { HostReleaseSource } from "./host-release-source.js";
import { HOST_CLI_LINKS, type HostUpgradeLayout } from "./host-upgrade-layout.js";

export interface HostUpgradeDependencies {
  layout: HostUpgradeLayout;
  installer: HostCliInstaller;
  probes: HostCliProbes;
  /** ADR-0950: keeps each repository's work ledger fold with the release about to run. */
  keepLedgerFolds: KeepHostLedgerFolds;
  now: () => Date;
  newActivationId: () => string;
  /** The install root ADR-0488's `current` pointer names, which pruning must keep. */
  readCliPointer: () => Promise<string | null>;
  /** ADR-0665: Node runtime retention after a host upgrade or a follower pass; never throws. */
  retainNodeRuntimes: (processTable: ReadProcessTable) => Promise<HostRuntimeRetention>;
  /** ADR-0665: the live processes and services that may still run an install. */
  inspectInstallConsumers: InspectInstallConsumers;
  /** ADR-0665: one `ps` snapshot; retention reads it once per run and again to re-check. */
  readProcessTable: ReadProcessTable;
}

export interface HostReleasePlan {
  status: "ready" | "current";
  repository: string;
  tag: string;
  version: string;
  commit: string;
  tree: string;
  installDirectory: string;
  links: HostLinkChange[];
  /** An earlier `lervo` on PATH that would still run instead of the activated link, if any. */
  pathShadow: string | null;
}

type HostUpgradeOutcome = { reconciledActivations: string[] } & (
  | (Omit<HostReleasePlan, "pathShadow"> & { status: "current"; reusedInstall: boolean })
  | {
      status: "activated";
      activation: HostActivationRecord;
      reusedInstall: boolean;
      /** The release directories install retention removed; `retention.installs` says more. */
      pruned: string[];
      /** ADR-0950: the folds the core starts from; a skipped one says why. */
      ledgerFolds: HostLedgerFoldReport;
    }
);

/** ADR-0665: every result reports what retention did, apart from what the upgrade did. */
export type HostUpgradeResult = HostUpgradeOutcome & { retention: HostRetentionReport };

export function newHostActivationId(): string {
  return `hact_${randomBytes(12).toString("hex")}`;
}

function linkChanges(
  layout: HostUpgradeLayout,
  current: ReadonlyMap<string, string | null>,
  targets: ReadonlyMap<string, string | null>,
): HostLinkChange[] {
  return HOST_CLI_LINKS.map(({ name }) => ({
    name,
    path: resolve(layout.binDirectory, name),
    previous: current.get(name) ?? null,
    current: targets.get(name) ?? null,
  }));
}

const unchanged = (changes: HostLinkChange[]) =>
  changes.every((change) => change.previous === change.current);

/**
 * The first `lervo` on PATH when it is not the managed link: activation would then not change
 * what a shell runs. A bin directory missing from PATH reports null too, since nothing shadows it.
 */
export async function findPathShadow(
  layout: HostUpgradeLayout,
  pathEnvironment: string | undefined,
): Promise<string | null> {
  const managed = resolve(layout.binDirectory, "lervo");
  for (const directory of (pathEnvironment ?? "").split(delimiter)) {
    if (directory === "") continue;
    const candidate = resolve(directory, "lervo");
    if (candidate === managed) return null;
    if ((await lstat(candidate).catch(() => null)) !== null) return candidate;
  }
  return null;
}

/** Read-only: what applying `tag` would install and which links it would switch. */
export async function planReleaseUpgrade(
  source: HostReleaseSource,
  tag: string,
  dependencies: Pick<HostUpgradeDependencies, "layout"> & { pathEnvironment?: string | undefined },
): Promise<HostReleasePlan> {
  const { layout } = dependencies;
  const { version, commit } = await readPublishedRelease(source, tag);
  const installDirectory = releaseInstallDirectory(layout, { version, commit: commit.sha });
  // Activation names the package's physical root, which exists only after the install; before
  // that, the plan names the stable path pnpm links it at.
  const root =
    (await installedPackageRoot(installDirectory)) ??
    resolve(installDirectory, "node_modules", "@lervo", "cli");
  const links = linkChanges(layout, await readHostLinks(layout), packageLinkTargets(root));
  return {
    status: unchanged(links) ? "current" : "ready",
    repository: source.repository,
    tag,
    version,
    commit: commit.sha,
    tree: commit.tree,
    installDirectory,
    links,
    pathShadow: await findPathShadow(layout, dependencies.pathEnvironment),
  };
}

/**
 * Removes release directories outside ADR-0665's retention; call only under the host upgrade lock.
 * Retention is housekeeping, and its failure must not report a settled activation as failed
 * (ADR-0575), so it is reported, never thrown; the next activation or follower pass runs it again.
 */
async function installRetention(
  dependencies: HostUpgradeDependencies,
  readPinned: () => Promise<(string | null)[]>,
  snapshot: ReadProcessTable,
): Promise<HostInstallRetention> {
  const { layout } = dependencies;
  try {
    const pinned = [await dependencies.readCliPointer(), ...(await readPinned())];
    return await retainHostInstalls(layout, pinned, {
      inspect: dependencies.inspectInstallConsumers,
      snapshot,
      fresh: dependencies.readProcessTable,
    });
  } catch (error) {
    return skippedInstalls(error);
  }
}

const runtimeRetention = (dependencies: HostUpgradeDependencies, snapshot: ReadProcessTable) =>
  dependencies.retainNodeRuntimes(snapshot).catch((error: unknown): HostRuntimeRetention => ({
    status: "skipped",
    reason: "retention_failed",
    detail: retentionDetail(error),
  }));

/**
 * ADR-0665 housekeeping after a follower pass: under the host upgrade lock, removes release
 * directories outside the rollback window, the caller's pins, and what live processes or services
 * use, then retires Node runtimes nothing uses. Both read one process snapshot. It reports a busy
 * lock or any failure.
 */
export async function retainHostReleases(
  dependencies: HostUpgradeDependencies,
  readPinned: () => Promise<(string | null)[]>,
): Promise<HostRetentionReport> {
  const snapshot = sharedProcessTable(dependencies.readProcessTable);
  const installs = await withHostUpgradeLock(dependencies.layout, () =>
    installRetention(dependencies, readPinned, snapshot),
  ).catch((error: unknown) => skippedInstalls(error));
  return { installs, runtimes: await runtimeRetention(dependencies, snapshot) };
}

/** Downloads, verifies, installs, switches, health-checks, and records one published release. */
export async function applyReleaseUpgrade(
  source: HostReleaseSource,
  tag: string,
  dependencies: HostUpgradeDependencies,
): Promise<HostUpgradeResult> {
  const snapshot = sharedProcessTable(dependencies.readProcessTable);
  const [outcome, installs] = await withHostUpgradeLock(dependencies.layout, () =>
    activateRelease(source, tag, dependencies, snapshot),
  );
  // ADR-0665: every host upgrade retires unused Node runtimes, outside the host upgrade lock.
  const runtimes = await runtimeRetention(dependencies, snapshot);
  return { ...outcome, retention: { installs, runtimes } };
}

async function activateRelease(
  source: HostReleaseSource,
  tag: string,
  dependencies: HostUpgradeDependencies,
  snapshot: ReadProcessTable,
): Promise<[HostUpgradeOutcome, HostInstallRetention]> {
  const { layout } = dependencies;
  const reconciledActivations = await reconcilePendingActivations(layout);
  const { commit } = await readPublishedRelease(source, tag);
  const { release, downloadDirectory } = await intakeVerifiedRelease(source, tag, layout, commit);
  const install = await installReleasePackage({
    layout,
    release,
    tarballPath: resolve(downloadDirectory, release.tarballName),
    installer: dependencies.installer,
  });
  const links = linkChanges(
    layout,
    await readHostLinks(layout),
    packageLinkTargets(install.packageRoot),
  );
  const noPins = async () => [];
  if (unchanged(links))
    return [
      {
        status: "current",
        repository: source.repository,
        tag,
        version: release.version,
        commit: release.commit,
        tree: release.tree,
        installDirectory: install.installDirectory,
        links,
        reusedInstall: install.reused,
        reconciledActivations,
      },
      await installRetention(dependencies, noPins, snapshot),
    ];
  const record: HostActivationRecord = {
    activationId: dependencies.newActivationId(),
    kind: "release",
    outcome: "pending",
    activatedAt: dependencies.now().toISOString(),
    links,
    release: {
      repository: source.repository,
      tag,
      version: release.version,
      commit: release.commit,
      tree: release.tree,
      tarballSha256: release.tarballSha256,
      installDirectory: install.installDirectory,
      downloadDirectory,
    },
  };
  // Before the switch: the core restarts on the new release as soon as the links name it.
  const ledgerFolds = await dependencies.keepLedgerFolds(install.packageRoot);
  const expected = new RegExp(`^lervo ${release.version.replaceAll(".", "\\.")}$`, "u");
  const journal = await activateLinks(layout, dependencies.probes, record, expected);
  const installs = await installRetention(dependencies, noPins, snapshot);
  return [
    {
      status: "activated",
      activation: journal.find((entry) => entry.activationId === record.activationId) ?? record,
      reusedInstall: install.reused,
      pruned: installs.removed,
      ledgerFolds,
      reconciledActivations,
    },
    installs,
  ];
}

export async function hostUpgradeStatus(layout: HostUpgradeLayout): Promise<{
  links: HostLinkState[];
  activations: HostActivationRecord[];
}> {
  return {
    links: await inspectHostLinks(layout),
    activations: await readActivationJournal(layout),
  };
}
