import { homedir, userInfo } from "node:os";
import { resolve } from "node:path";

import { programInBand, type ProgramCall } from "@lervo/node-work-admission";

import { runProviderCliCommand, type ProviderCliCommandResult } from "./provider-cli-command.js";
import { executableRealPath } from "./provider-cli-identity.js";
import { providerCliBins } from "./provider-cli-locations.js";
export { executableRealPath, identifyProviderCli } from "./provider-cli-identity.js";
export type { BackgroundProvider, ProviderCliIdentity } from "./provider-cli-identity.js";
import type { BackgroundProvider } from "./provider-cli-identity.js";

export interface ProviderCliDetectionPorts {
  home: string;
  shell: string;
  prefixes?: readonly string[];
  /** Starts the login shell another way; a caller that names none starts it as it is. */
  shellStartedAs?: (program: ProgramCall) => ProgramCall;
  command(
    executable: string,
    args: string[],
    timeoutMs: number,
    environment?: NodeJS.ProcessEnv,
  ): Promise<ProviderCliCommandResult>;
}
export function defaultProviderCliDetectionPorts(): ProviderCliDetectionPorts {
  let account: { homedir?: string; shell?: string | null } = {};
  try {
    account = userInfo();
  } catch {
    /* System directories remain available without an account entry. */
  }
  return {
    home: process.env.HOME?.trim() || account.homedir || homedir() || "/",
    shell: process.env.SHELL?.trim() || account.shell || "/bin/sh",
    // ADR-1182: the resident's own band gives a busy Mac's shell no core before its time limit.
    shellStartedAs: (program) => programInBand(program, "application"),
    command: runProviderCliCommand,
  };
}

// Names are positional parameters. Shell startup customizations cannot substitute an alias or function.
export const PROVIDER_CLI_LOOKUP =
  'unalias -a 2>/dev/null; for name do unset -f "$name" 2>/dev/null; done; printf "\\0%s\\0" "$PATH"; for name do command -v "$name" || :; done';

/**
 * The shells asked for the owner's PATH, in order (ADR-0762). The owner's terminal opens an
 * interactive login shell, and many installers, such as bun's, add their directory only to the
 * interactive startup file (`~/.zshrc`), which a login shell alone never reads. A startup file that
 * fails or hangs without a terminal falls back to the login shell alone.
 */
export const LOGIN_SHELL_LOOKUPS = [
  { flags: "-ilc", timeoutMs: 5_000, interactive: true },
  { flags: "-lc", timeoutMs: 3_000, interactive: false },
] as const;

export type LoginShellFailure = "login_shell_failed" | "login_shell_timed_out";

function loginShellFailure(status: ProviderCliCommandResult["status"]): LoginShellFailure {
  return status === "timed_out" ? "login_shell_timed_out" : "login_shell_failed";
}

/** One shell's lookup: its fields when it printed a usable PATH, otherwise null. */
async function lookUpLoginShell(
  ports: ProviderCliDetectionPorts,
  shell: string,
  flags: string,
  timeoutMs: number,
  environment: NodeJS.ProcessEnv,
): Promise<{ status: ProviderCliCommandResult["status"]; fields: string[] | null }> {
  const asked: ProgramCall = {
    command: shell,
    args: [flags, PROVIDER_CLI_LOOKUP, "lervo-provider-lookup", "codex", "claude"],
  };
  const program = ports.shellStartedAs?.(asked) ?? asked;
  const lookup = await ports.command(program.command, program.args, timeoutMs, environment);
  const fields = lookup.stdout.split("\0");
  const loginPath = fields.at(-2);
  const valid =
    lookup.status === "completed" &&
    fields.length >= 3 &&
    loginPath !== undefined &&
    loginPath.length > 0 &&
    loginPath.length <= 8192 &&
    !/[\x00-\x1f\x7f]/u.test(loginPath);
  return { status: lookup.status, fields: valid ? fields : null };
}

export async function detectProviderCliPaths(ports: ProviderCliDetectionPorts): Promise<{
  paths: Record<BackgroundProvider, string[]>;
  environment: NodeJS.ProcessEnv;
  failure: LoginShellFailure | null;
  interactiveLogin: boolean;
  /** Why the interactive login shell gave no PATH; null when it did. */
  interactiveFailure: LoginShellFailure | null;
}> {
  const paths: Record<BackgroundProvider, string[]> = { codex: [], claude: [] };
  const bins = await providerCliBins(ports.home, ports.prefixes);
  const environment = {
    HOME: ports.home,
    SHELL: ports.shell,
    PATH: bins.join(":") + ":/usr/bin:/bin",
  };
  const shell = await executableRealPath(ports.shell);
  let lookup: { status: ProviderCliCommandResult["status"]; fields: string[] | null } = {
    status: "failed",
    fields: null,
  };
  let interactiveFailure: LoginShellFailure | null = "login_shell_failed";
  if (shell !== null)
    for (const { flags, timeoutMs, interactive } of LOGIN_SHELL_LOOKUPS) {
      lookup = await lookUpLoginShell(ports, shell, flags, timeoutMs, environment);
      if (interactive)
        interactiveFailure = lookup.fields === null ? loginShellFailure(lookup.status) : null;
      if (lookup.fields !== null) break;
    }
  const fields = lookup.fields;
  const failure = fields === null ? loginShellFailure(lookup.status) : null;
  if (fields !== null) {
    environment.PATH = fields.at(-2)!;
    for (const line of fields.at(-1)!.split(/\r?\n/u)) {
      if ((await executableRealPath(line)) === null) continue;
      const name = line.split("/").at(-1);
      if (name === "codex" || name === "claude") paths[name].push(line);
    }
  }
  for (const provider of ["codex", "claude"] as const)
    for (const directory of bins) paths[provider].push(resolve(directory, provider));
  return {
    paths: {
      codex: [...new Set(paths.codex)].slice(0, 16),
      claude: [...new Set(paths.claude)].slice(0, 16),
    },
    environment,
    failure,
    interactiveLogin: interactiveFailure === null,
    interactiveFailure,
  };
}
