// Work a served hook handed on so it holds no slot of the context server or a lane (ADR-0798):
// a turn judgment's provider calls, and the answer that waits for them. Unlike abandoned work
// (terminal-abandoned-work.ts), it reads nothing of the session that served it, so the process
// serves the next hook beside it, and only waits for it before it exits.
import type { TerminalWorkName } from "./terminal-abandoned-work.js";

const parked = new Map<Promise<unknown>, TerminalWorkName>();

/** Keeps `work`, named `name`, until it settles; the process waits for it before it exits. */
export function parkTerminalWork(work: Promise<unknown>, name: TerminalWorkName): void {
  parked.set(work, name);
  const leave = () => parked.delete(work);
  void work.then(leave, leave);
}

/** The names of the parked work still running, each once. */
export function parkedTerminalWork(): readonly TerminalWorkName[] {
  return [...new Set(parked.values())].sort();
}

/** Resolves once every piece of parked work, also work parked meanwhile, settled. */
export async function parkedTerminalWorkSettled(): Promise<void> {
  while (parked.size > 0) await Promise.allSettled([...parked.keys()]);
}
