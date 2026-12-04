// Work a hook's deadline gave up on. The in-process hook drops it by exiting. A context server
// process serves the next hook instead, so it has to know whether such work still runs: each
// deadline reports the work it abandoned here, and the served hook waits for it before the next
// request (resident-context-socket.md). Elapsed time cannot tell: a slow hook whose work all
// finished left nothing behind, and a fast one may have.

let listener: ((work: Promise<unknown>) => void) | null = null;

/**
 * Receives each piece of work a deadline abandons from now on, or stops with `null`. A context
 * server process serves one hook at a time and watches only while it does.
 */
export function watchAbandonedTerminalWork(next: ((work: Promise<unknown>) => void) | null): void {
  listener = next;
}

/** Reports `work` that a deadline stopped waiting for while it may still be running. */
export function abandonTerminalWork(work: Promise<unknown>): void {
  listener?.(work);
}
