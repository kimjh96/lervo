// The one line a context server process writes to the host's log before it exits for an overrun
// (resident-context-socket.md). It names code names and counts only: no path, session, or prompt.
import { openProcessCostScopes, type OpenProcessCostScope } from "@lervo/repository-knowledge";

import type { TerminalWorkName } from "./terminal-abandoned-work.js";
import type { TerminalContextKind } from "./terminal-context-request.js";
import type { TerminalContextOverrunReason } from "./terminal-context-serving.js";
import { recentEventLoopStalls, type EventLoopStall } from "./terminal-event-loop-stalls.js";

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
    /**
     * The process's latest event-loop stalls of a second or more, oldest first: synchronous work
     * that held every scope, including work that ended before the exit (pli_c65a9dd1).
     */
    stalls: readonly EventLoopStall[];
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
  const stalls = recentEventLoopStalls();
  return {
    at: at.toISOString(),
    contextServerExit: { lane, reason, kind, running, open, openOmitted, stalls },
  };
}
