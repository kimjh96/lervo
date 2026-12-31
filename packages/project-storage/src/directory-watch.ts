import { watch, type FSWatcher } from "node:fs";

/**
 * How long after a watch was opened or closed its gap is looked at: once soon, and once when the
 * new event stream surely runs even on a busy host.
 */
const WATCH_GAP_LOOK_DELAYS_MILLISECONDS = [250, 2_000] as const;

/** What reads again after a gap. One set, because the gap is the whole process's: see below. */
const gapListeners = new Set<() => void>();
const pendingLooks = new Map<number, { again: boolean }>();

/**
 * Opens a kernel watch on one directory. On macOS all directory watches of a process share one
 * event stream, and opening or closing any of them starts that stream anew: a change to another
 * watched directory in the moment around it is never delivered. Every directory watch is opened
 * here, so that whoever watches is told of each such gap through `onWatchGap` (ADR-1166).
 */
export function watchDirectory(
  directory: string,
  options: { recursive?: boolean },
  listener: (event: string, name: string | null) => void,
): FSWatcher {
  const watcher = watch(
    directory,
    { persistent: false, recursive: options.recursive ?? false },
    (event, name) => listener(event, name === null ? null : name.toString()),
  );
  // A watch that fails is closed by Node without a `close` event.
  for (const end of ["close", "error"]) watcher.once(end, lookAtGap);
  lookAtGap();
  return watcher;
}

/**
 * Calls `look` after each gap, once what it may have hidden can be read. `look` compares what it
 * watches with what it last knew: a gap says only that a change may have been missed. Returns how
 * to stop.
 */
export function onWatchGap(look: () => void): () => void {
  gapListeners.add(look);
  return () => void gapListeners.delete(look);
}

function lookAtGap(): void {
  for (const delay of WATCH_GAP_LOOK_DELAYS_MILLISECONDS) lookAfter(delay);
}

/** One look per delay is on its way at a time; a gap that comes meanwhile gets one more after it. */
function lookAfter(delay: number): void {
  const pending = pendingLooks.get(delay);
  if (pending !== undefined) {
    pending.again = true;
    return;
  }
  const look = { again: false };
  pendingLooks.set(delay, look);
  setTimeout(() => {
    pendingLooks.delete(delay);
    if (look.again) lookAfter(delay);
    for (const listener of [...gapListeners]) if (gapListeners.has(listener)) listener();
  }, delay).unref();
}
