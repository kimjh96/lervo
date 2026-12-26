import type { TerminalHooksOnboarding } from "./terminal-hooks-onboarding.js";

/** The lines a command that starts a project prints for its provider hooks. */
export function terminalHooksText(result: TerminalHooksOnboarding): string {
  switch (result.status) {
    case "current":
      return "terminal hooks: current\n";
    case "installed":
      return `${[
        `terminal hooks: installed, not committed: ${result.changedPaths.join(", ")}`,
        ...(result.undo === null ? [] : [`Undo: ${result.undo}`]),
        `ACTION REQUIRED ONCE FOR CODEX: ${result.activation.requiredOnce.instruction}`,
      ].join("\n")}\n`;
    case "not_installed":
      return `${[
        `terminal hooks: not installed [${result.code}]${result.detail === null ? "" : ` ${result.detail}`}`,
        ...result.blockers.map((blocker) => `  [${blocker.code}] ${blocker.path}`),
        "Until they are, a session you start in a terminal here gets no owner rule. lervo upgrade shows what holds them, and lervo upgrade --apply tries again.",
      ].join("\n")}\n`;
  }
}
