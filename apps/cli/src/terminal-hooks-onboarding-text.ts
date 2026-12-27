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

type NotInstalled = Extract<TerminalHooksOnboarding, { status: "not_installed" }>;

/** What to do about hooks that were not installed; a retry only where one can succeed. */
function nextStep({ blockers, ownerRelease, retry, upgrade }: NotInstalled): string {
  if (retry === null)
    return `The check after the change failed, and the same change would fail again. Lervo tries again once the change is different, as after a Lervo update. ${upgrade} shows what holds them.`;
  if (ownerRelease !== null)
    return `The owner holds them. ${retry} ends the hold and installs them.`;
  return blockers.length > 0
    ? `Fix the files named above, and then ${retry} tries again. ${upgrade} shows what holds them.`
    : `${upgrade} shows what holds them, and ${retry} tries again.`;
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
        nextStep(result),
      ].join("\n")}\n`;
  }
}
