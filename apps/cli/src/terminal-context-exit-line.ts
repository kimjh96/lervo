// The one line a context server process writes to the host's log before it exits for an overrun
// (resident-context-socket.md). It names code names and counts only: no path, session, or prompt.
import { openProcessCostScopes, type OpenProcessCostScope } from "@lervo/repository-knowledge";

import type { TerminalWorkName } from "./terminal-abandoned-work.js";
import type { TerminalContextKind } from "./terminal-context-request.js";
import type { TerminalContextOverrunReason } from "./terminal-context-server.js";

export interface TerminalContextExitLine {
  at: string;
  contextServerExit: {
    lane: number;
    reason: TerminalContextOverrunReason;
    kind: TerminalContextKind;
    running: readonly TerminalWorkName[];
    /** The scopes the work left running still waits in, the longest-running first. */
    open: readonly OpenProcessCostScope[];
    /** Open scopes past the listed ones. */
    openOmitted: number;
  };
}

/** The exit line for lane `lane`, with the open scopes the process watched (pli_c65a9dd1). */
export function terminalContextExitLine(
  lane: number,
  reason: TerminalContextOverrunReason,
  kind: TerminalContextKind,
  running: readonly TerminalWorkName[],
  at: Date = new Date(),
): TerminalContextExitLine {
  const { scopes: open, omitted: openOmitted } = openProcessCostScopes();
  return {
    at: at.toISOString(),
    contextServerExit: { lane, reason, kind, running, open, openOmitted },
  };
}
