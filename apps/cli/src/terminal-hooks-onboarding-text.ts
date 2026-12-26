import type { TerminalHooksOnboarding } from "./terminal-hooks-onboarding.js";
import { unfinishedTerminalStepLines } from "./terminal-integration-unfinished.js";

/** Where the changed files are: in a new project's first commit, or left for the owner to commit. */
function whereChanged(changed: readonly string[], committed: readonly string[]): string {
  const left = changed.filter((path) => !committed.includes(path));
  return [
    ...(committed.length === 0 ? [] : [`in the first commit: ${committed.join(", ")}`]),
    ...(left.length === 0 ? [] : [`not committed: ${left.join(", ")}`]),
  ].join("; ");
}

/** The lines a command that starts a project prints for its provider hooks. */
export function terminalHooksText(result: TerminalHooksOnboarding): string {
  switch (result.status) {
    case "current":
      return "terminal hooks: current\n";
    case "installed":
      return `${[
        `terminal hooks: installed, ${whereChanged(result.changedPaths, result.committedPaths)}`,
        ...(result.undo === null ? [] : [`Undo: ${result.undo}`]),
        ...(result.undo === null || result.committedPaths.length === 0
          ? []
          : ["The undo leaves the committed files as changes for you to commit."]),
        ...unfinishedTerminalStepLines(result.unfinished),
        `ACTION REQUIRED ONCE FOR CODEX: ${result.activation.requiredOnce.instruction}`,
      ].join("\n")}\n`;
    case "not_installed":
      return `${[
        `terminal hooks: not installed [${result.code}]${result.detail === null ? "" : ` ${result.detail}`}`,
        ...result.blockers.map((blocker) => `  [${blocker.code}] ${blocker.path}`),
        "Until they are, a session you start in a terminal here gets no owner rule.",
        result.ownerRelease === null
          ? `${result.upgrade} shows what holds them, and ${result.upgrade} --apply tries again.`
          : `The owner holds them. ${result.ownerRelease} ends the hold, and then ${result.upgrade} --apply installs them.`,
      ].join("\n")}\n`;
  }
}
