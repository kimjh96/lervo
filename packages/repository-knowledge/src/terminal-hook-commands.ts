// The commands that run Lervo's terminal hook: how a settings file writes one, and how one is
// recognized in any settings file a provider merges, whichever program it runs.
import {
  HOST_LAUNCHER_FILE,
  RUNTIME_PATH,
  type TerminalIntegrationProvider,
} from "./terminal-integration-contract.js";

export function terminalHookCommand(provider: TerminalIntegrationProvider): string {
  return `node "$(git rev-parse --show-toplevel)/${RUNTIME_PATH}" --provider ${provider} --contract 2`;
}

export function terminalHookWindowsCommand(provider: TerminalIntegrationProvider): string {
  return `powershell.exe -NoProfile -NonInteractive -Command "$root = git rev-parse --show-toplevel; if ($LASTEXITCODE -ne 0) { exit 2 }; & node (Join-Path $root '${RUNTIME_PATH}') --provider ${provider} --contract 2"`;
}

/** Whose terminal hook `command` runs through the CLI or a repository's launcher; null for others. */
export function lervoTerminalProvider(command: string): TerminalIntegrationProvider | null {
  if (!(CLI_TERMINAL_HOOK.test(command) || command.includes(RUNTIME_PATH))) return null;
  return namedProvider(command);
}

/** The provider a hook command names. */
function namedProvider(command: string): TerminalIntegrationProvider | null {
  if (/--provider\s+codex\b/u.test(command)) return "codex";
  if (/--provider\s+claude\b/u.test(command)) return "claude";
  return null;
}

/** The CLI's own terminal hook in a command, which needs no launcher in the repository. */
export const CLI_TERMINAL_HOOK = /\blervo\s+terminal\s+hook\b/u;

/** The host's launcher in a command, quoted as one shell word: a hosted session's own file runs it. */
const HOST_LAUNCHER = new RegExp(
  `/${HOST_LAUNCHER_FILE.replace(".", "\\.")}'\\s+--provider\\s`,
  "u",
);

/**
 * Whether `command` runs Lervo's terminal hook for `provider`: through the CLI or the host's
 * launcher, or through the repository's launcher while `launcher` says that it is present.
 */
export function runsTerminalHook(
  command: string,
  provider: TerminalIntegrationProvider,
  launcher: boolean,
): boolean {
  return (
    namedProvider(command) === provider &&
    (CLI_TERMINAL_HOOK.test(command) ||
      HOST_LAUNCHER.test(command) ||
      (launcher && command.includes(RUNTIME_PATH)))
  );
}
