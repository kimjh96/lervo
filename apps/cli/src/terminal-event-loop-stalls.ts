// The event loop's recent stalls in a context server process, for its exit line
// (resident-context-socket.md). A run that overran while every scope it waited in was an await may
// still have been held by synchronous work that ended before the exit: on 2026-12-08 a whole-history
// work-ledger read held lanes for 17 to 40 s, and a hook beside it showed only its own awaits
// (pli_c65a9dd1). Durations only: nothing of a session, path, or prompt.
//
// An exit line is written only while a served request runs or drains, so the watch looks only then:
// each request holds it from its commit until it settled, and an idle process arms no timer
// (ADR-0602, pli_af38552e).

/** How often the watch looks; a stall is the time a look came late by. */
const TICK_MS = 250;
/** Shorter delays are ordinary scheduling, not a stall worth a line. */
const STALL_MS = 1_000;
/** The stalls kept, newest last. */
const KEPT = 8;

export interface EventLoopStall {
  /** How long the event loop could not run a timer. */
  milliseconds: number;
  /** How long before the line was written the stall ended. */
  endedMillisecondsAgo: number;
}

interface Watch {
  stalls: { milliseconds: number; endedAt: number }[];
  /** When the next look is due. */
  expected: () => number;
  timer: NodeJS.Timeout;
}

let watch: Watch | null = null;
let holds = 0;

function startWatch(now: () => number): Watch {
  let expected = now() + TICK_MS;
  const stalls: Watch["stalls"] = [];
  const timer = setInterval(() => {
    const at = now();
    const late = at - expected;
    if (late >= STALL_MS) {
      stalls.push({ milliseconds: Math.round(late), endedAt: at });
      if (stalls.length > KEPT) stalls.shift();
    }
    expected = at + TICK_MS;
  }, TICK_MS);
  // The watch never keeps a process alive on its own.
  timer.unref();
  return { stalls, expected: () => expected, timer };
}

/**
 * Holds the watch until the returned function releases this hold; the first hold starts it and the
 * last release stops it and forgets its stalls. A release after the first changes nothing. `now` is
 * for tests, is read on `performance.now()`'s clock, and counts only for the hold that starts it.
 */
export function holdEventLoopWatch(now: () => number = () => performance.now()): () => void {
  holds += 1;
  watch ??= startWatch(now);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    holds -= 1;
    if (holds > 0 || watch === null) return;
    clearInterval(watch.timer);
    watch = null;
  };
}

/** Whether the watch holds a timer now: only while a hold is open. */
export function eventLoopWatchArmed(): boolean {
  return watch !== null;
}

/**
 * The stalls seen so far, oldest first, and one ending now when the look due is that late: an exit
 * runs in a timer that may come before the watch's own look after the stall that held both.
 * None when the process does not watch.
 */
export function recentEventLoopStalls(now: number = performance.now()): EventLoopStall[] {
  if (watch === null) return [];
  const seen = watch.stalls.map(({ milliseconds, endedAt }) => ({
    milliseconds,
    endedMillisecondsAgo: Math.max(0, Math.round(now - endedAt)),
  }));
  const late = now - watch.expected();
  return late >= STALL_MS
    ? [...seen, { milliseconds: Math.round(late), endedMillisecondsAgo: 0 }].slice(-KEPT)
    : seen;
}
