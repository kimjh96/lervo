// Whether the window a scenario reads stays one a person sees. WebKit stops a covered window's
// frames, so a scenario whose window is covered otherwise waits out every frame-counted limit.

import { onceHiddenFor } from "../visibility";

/** The scenarios that hide the window themselves; every other one reads a window a person sees. */
const HIDES_ITSELF: ReadonlySet<string> = new Set(["idle-hidden"]);
/**
 * How long a window that a scenario reads may stay hidden or covered before the scenario stops:
 * longer than the shell takes to show a window it opened hidden, and short of every wait.
 */
const COVERED_MS = 2_000;

/**
 * Fails once the window has stayed hidden or covered for `COVERED_MS`, naming when. WebKit stops a
 * covered window's frames, and every wait here counts its limit in frames, so a covered scenario
 * otherwise never reports (pli_f16e819f: a preview covered by another window from 2 s on).
 */
function whenCovered(): { covered: Promise<never>; stop: () => void } {
  let stop = () => {};
  const covered = new Promise<never>((_, reject) => {
    stop = onceHiddenFor(() => {
      reject(new Error(`measure_window_covered: ${String(Math.round(performance.now()))} ms`));
    }, COVERED_MS);
  });
  return { covered, stop };
}

/** Watches the window `scenario` reads, or `null` for a scenario that hides the window itself. */
export function watchCovered(
  scenario: string,
): { covered: Promise<never>; stop: () => void } | null {
  return HIDES_ITSELF.has(scenario) ? null : whenCovered();
}
