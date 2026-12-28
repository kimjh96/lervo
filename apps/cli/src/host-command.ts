import { homedir } from "node:os";
import { isAbsolute } from "node:path";

import { checkSlotUsage, runCheckSlotCommand } from "./check-slot-command.js";
import { readCurrentCliInstall } from "./cli-install-pointer.js";
import { CommandFailure, CommandUsageError, writeCommandError } from "./command-error-output.js";
import { pnpmInstaller } from "./host-cli-install.js";
import { hostFollowUsage, parseHostFollowArguments } from "./host-follow-arguments.js";
import {
  runHostFollowCommand,
  type HostFollowContext,
  type HostFollowOverrides,
} from "./host-follow-command.js";
import {
  createGhReleaseSource,
  isRepositoryCoordinate,
  type HostReleaseSource,
} from "./host-release-source.js";
import {
  applyReleaseUpgrade,
  hostUpgradeStatus,
  newHostActivationId,
  planReleaseUpgrade,
  type HostUpgradeDependencies,
} from "./host-upgrade.js";
import {
  formatHostReleasePlan,
  formatHostRollbackResult,
  formatHostUpgradeResult,
  formatHostUpgradeStatus,
} from "./host-upgrade-format.js";
import { hostUpgradeLayout, type HostUpgradeLayout } from "./host-upgrade-layout.js";
import { installedCliProbes } from "./host-link-activation.js";
import { retainNodeRuntimes } from "./node-runtime-retention.js";
import { hostInstallConsumers } from "./host-install-consumers.js";
import {
  hostLedgerFoldPorts,
  KEEP_LEDGER_FOLD_ACTION,
  keepHostLedgerFolds,
  runKeepLedgerFoldCommand,
} from "./host-ledger-folds.js";
import { readHostProcessTable } from "./host-process-observation.js";
import { rollbackActivation } from "./host-upgrade-rollback.js";
import type { CliIo } from "./types.js";

export const hostUsage = `  lervo host upgrade --from-release <tag> --repository <owner/name> [--apply] [--bin-directory <path>] [--json]
  lervo host upgrade --rollback <activation-id> [--apply] [--bin-directory <path>] [--json]
  lervo host upgrade --status [--bin-directory <path>] [--json]
${hostFollowUsage}
${checkSlotUsage}`;

/** Test seam: the release source, host paths, installer, health probes, and PATH. */
export interface HostCommandOverrides {
  createSource?: (repository: string) => HostReleaseSource;
  homeDirectory?: string;
  platform?: NodeJS.Platform;
  installer?: HostUpgradeDependencies["installer"];
  probes?: HostUpgradeDependencies["probes"];
  keepLedgerFolds?: HostUpgradeDependencies["keepLedgerFolds"];
  pathEnvironment?: string;
  now?: () => Date;
  newActivationId?: () => string;
  inspectInstallConsumers?: HostUpgradeDependencies["inspectInstallConsumers"];
  readProcessTable?: HostUpgradeDependencies["readProcessTable"];
  follow?: HostFollowOverrides;
}

type HostUpgradeMode =
  | { kind: "release"; tag: string; repository: string }
  | { kind: "rollback"; activationId: string }
  | { kind: "status" };

interface HostUpgradeArguments {
  mode: HostUpgradeMode;
  apply: boolean;
  json: boolean;
  binDirectory?: string;
}

const activationIdPattern = /^hact_[a-f0-9]{24}$/u;

function invalid(message: string): never {
  throw new CommandUsageError(message, { code: "host_upgrade_arguments_invalid" });
}

function parseHostUpgradeArguments(args: string[]): HostUpgradeArguments {
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] as string;
    if (["--apply", "--json", "--status"].includes(argument)) flags.add(argument);
    else if (
      ["--from-release", "--repository", "--rollback", "--bin-directory"].includes(argument)
    ) {
      const value = args[index + 1];
      if (value === undefined || value.startsWith("--")) invalid(`${argument} needs a value.`);
      values.set(argument, value);
      index += 1;
    } else invalid(`Unknown host upgrade argument: ${argument}`);
  }
  const tag = values.get("--from-release");
  const repository = values.get("--repository");
  const activationId = values.get("--rollback");
  const modes = [tag, activationId, flags.has("--status") ? "status" : undefined].filter(
    (value) => value !== undefined,
  );
  if (modes.length !== 1) invalid("Pass exactly one of --from-release, --rollback, or --status.");
  let mode: HostUpgradeMode;
  if (tag !== undefined) {
    if (repository === undefined || !isRepositoryCoordinate(repository))
      invalid("--from-release needs --repository <owner/name>.");
    mode = { kind: "release", tag, repository };
  } else if (activationId !== undefined) {
    if (!activationIdPattern.test(activationId))
      invalid(`${activationId} is not an activation id.`);
    mode = { kind: "rollback", activationId };
  } else mode = { kind: "status" };
  if (mode.kind !== "release" && repository !== undefined)
    invalid("--repository applies only to --from-release.");
  if (mode.kind === "status" && flags.has("--apply")) invalid("--status never changes anything.");
  const binDirectory = values.get("--bin-directory");
  if (binDirectory !== undefined && !isAbsolute(binDirectory))
    invalid("--bin-directory must be an absolute path.");
  return {
    mode,
    apply: flags.has("--apply"),
    json: flags.has("--json"),
    ...(binDirectory === undefined ? {} : { binDirectory }),
  };
}

function hostPlatform(overrides: HostCommandOverrides): NodeJS.Platform {
  const platform = overrides.platform ?? process.platform;
  if (platform === "win32")
    throw new CommandFailure(
      "host_upgrade_platform_unsupported",
      "lervo host upgrade supports macOS and Linux hosts.",
    );
  return platform;
}

function upgradeDependencies(
  layout: HostUpgradeLayout,
  platform: NodeJS.Platform,
  overrides: HostCommandOverrides,
): HostUpgradeDependencies {
  return {
    layout,
    installer: overrides.installer ?? pnpmInstaller,
    probes: overrides.probes ?? installedCliProbes,
    keepLedgerFolds:
      overrides.keepLedgerFolds ?? keepHostLedgerFolds(hostLedgerFoldPorts(process.env)),
    now: overrides.now ?? (() => new Date()),
    newActivationId: overrides.newActivationId ?? newHostActivationId,
    readCliPointer: () => readCurrentCliInstall(overrides.homeDirectory, platform),
    retainNodeRuntimes: (snapshot) =>
      retainNodeRuntimes(
        {
          platform,
          ...(overrides.homeDirectory === undefined
            ? {}
            : { homeDirectory: overrides.homeDirectory }),
        },
        snapshot,
      ),
    inspectInstallConsumers:
      overrides.inspectInstallConsumers ??
      hostInstallConsumers(overrides.homeDirectory ?? homedir(), platform),
    readProcessTable: overrides.readProcessTable ?? readHostProcessTable,
  };
}

function followContext(overrides: HostCommandOverrides): HostFollowContext {
  const platform = hostPlatform(overrides);
  return {
    homeDirectory: overrides.homeDirectory ?? homedir(),
    platform,
    layout: (binDirectory) =>
      hostUpgradeLayout({ homeDirectory: overrides.homeDirectory, platform, binDirectory }),
    upgradeDependencies: (layout) => upgradeDependencies(layout, platform, overrides),
    createSource: overrides.createSource ?? createGhReleaseSource,
    follow: overrides.follow ?? {},
  };
}

async function runHostUpgrade(
  parsed: HostUpgradeArguments,
  io: CliIo,
  overrides: HostCommandOverrides,
): Promise<number> {
  const platform = hostPlatform(overrides);
  const layout = hostUpgradeLayout({
    homeDirectory: overrides.homeDirectory,
    platform,
    binDirectory: parsed.binDirectory,
  });
  const dependencies = upgradeDependencies(layout, platform, overrides);
  const write = (operation: string, result: object, text: string) =>
    io.stdout(
      parsed.json
        ? `${JSON.stringify({ schemaVersion: 1, operation, ...result }, null, 2)}\n`
        : text,
    );
  const { mode } = parsed;
  if (mode.kind === "status") {
    const status = await hostUpgradeStatus(layout);
    write("host_upgrade_status", status, formatHostUpgradeStatus(status));
  } else if (mode.kind === "rollback") {
    const result = await rollbackActivation(mode.activationId, parsed.apply, dependencies);
    write("host_upgrade_rollback", result, formatHostRollbackResult(result));
  } else {
    const source = (overrides.createSource ?? createGhReleaseSource)(mode.repository);
    if (parsed.apply) {
      const result = await applyReleaseUpgrade(source, mode.tag, dependencies);
      write("host_upgrade", result, formatHostUpgradeResult(result));
    } else {
      const plan = await planReleaseUpgrade(source, mode.tag, {
        layout,
        pathEnvironment: overrides.pathEnvironment ?? process.env.PATH,
      });
      write("host_upgrade_plan", plan, formatHostReleasePlan(plan));
    }
  }
  return 0;
}

/**
 * `lervo host upgrade`: install a verified published release on this host (ADR-0571), or follow
 * the newest one (ADR-0575).
 */
export async function runHostCommand(
  args: string[],
  io: CliIo,
  overrides: HostCommandOverrides = {},
): Promise<number> {
  if (args[0] === "check-slots") return runCheckSlotCommand(args.slice(1), io);
  if (args[0] === KEEP_LEDGER_FOLD_ACTION) return runKeepLedgerFoldCommand(args.slice(1), io);
  const json = args.includes("--json");
  try {
    if (args[0] !== "upgrade") invalid("Specify a supported host action.");
    if (args.includes("--follow"))
      return await runHostFollowCommand(
        parseHostFollowArguments(args.slice(1)),
        io,
        followContext(overrides),
      );
    return await runHostUpgrade(parseHostUpgradeArguments(args.slice(1)), io, overrides);
  } catch (error) {
    writeCommandError(io, error, { json, usage: hostUsage });
    return 1;
  }
}
