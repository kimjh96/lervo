// Whether the window a scenario reads is on screen. WebKit stops a hidden window's frames, so a
// scenario whose window never shows otherwise waits out every frame-counted limit.

import { onceHiddenFor } from "../visibility";

/** The scenarios that hide the window themselves; every other one reads one that is on screen. */
const HIDES_ITSELF: ReadonlySet<string> = new Set(["idle-hidden"]);
/**
 * How long a window that a scenario reads may stay hidden before the scenario stops:
 * longer than the shell takes to show a window it opened hidden, and short of every wait.
 */
const HIDDEN_MS = 2_000;

/**
 * Fails once the window has stayed hidden for `HIDDEN_MS`, naming when. A window another one covers
 * draws on and is not hidden: the shell turns that rule of WebKit's off for a measured window
 * (`draw_while_covered` in `measure.rs`). What is left is an app that does not show its window, or
 * a WebKit that did not take the setting, which the shell reports on its error stream.
 */
function whenHidden(): { hidden: Promise<never>; stop: () => void } {
  let stop = () => {};
  const hidden = new Promise<never>((_, reject) => {
    stop = onceHiddenFor(() => {
      reject(new Error(`measure_window_hidden: ${String(Math.round(performance.now()))} ms`));
    }, HIDDEN_MS);
  });
  return { hidden, stop };
}

/** Watches the window `scenario` reads, or `null` for a scenario that hides the window itself. */
export function watchHidden(scenario: string): { hidden: Promise<never>; stop: () => void } | null {
  return HIDES_ITSELF.has(scenario) ? null : whenHidden();
}
