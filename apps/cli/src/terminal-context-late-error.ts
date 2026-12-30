// What a served hook says on its error output after its answer went out (ADR-0636). The client that
// would show it is gone, whatever launcher it has, so the host's log keeps it: one line for each
// message, with code names only and no path, session, or prompt (resident-context-socket.md).
import { writeSync } from "node:fs";

import { codedMessageNames, type CodedMessageNames } from "./terminal-coded-message.js";
import type { TerminalContextKind } from "./terminal-context-request.js";

export interface TerminalContextLateErrorLine {
  at: string;
  contextServerLateError: { kind: TerminalContextKind } & CodedMessageNames;
}

export function terminalContextLateErrorLine(
  kind: TerminalContextKind,
  message: string,
  at: Date = new Date(),
): TerminalContextLateErrorLine {
  return {
    at: at.toISOString(),
    contextServerLateError: { kind, ...codedMessageNames(message) },
  };
}

/** A served hook's error output: its answer takes what came before it, and `late` the rest. */
export function servedHookErrors(late: (message: string) => void): {
  write: (message: string) => void;
  takeForAnswer: () => string;
} {
  let text = "";
  let taken = false;
  return {
    write: (message) => {
      if (taken) late(message);
      else text += message;
    },
    takeForAnswer: () => {
      taken = true;
      return text;
    },
  };
}

/** Writes the line at once: an overrun may end the process before the hook's records do. */
export function logTerminalContextLateError(kind: TerminalContextKind, message: string): void {
  try {
    writeSync(2, `${JSON.stringify(terminalContextLateErrorLine(kind, message))}\n`);
  } catch {
    // A log that cannot be written never fails the hook's records.
  }
}
