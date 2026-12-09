// The layout harness's arriving message (ADE motion, "A message arrives live"). It mounts the real
// `ArrivingRow` and turns its arrival off through the real `forgetArrivals`, as the conversation
// store does, so `scripts/layout-message-fade.mjs` can paint the row late, turn its arrival off while
// it fades, and read whether the fade ran to its end.
import { flushSync } from "react-dom";
import type { Root } from "react-dom/client";

import { ArrivingRow } from "../../src/features/conversation/view/ArrivingRow";
import { forgetArrivals } from "../../src/features/workspaces/model";

/** The message the row holds. */
const WORDS = "A message that arrives";

/** The virtual list's measuring ref, which the harness does not need. */
const measure = () => undefined;

/** Shows the row, or nothing while it has not painted yet. */
function render(root: Root, painted: boolean, arrived: boolean): void {
  flushSync(() => {
    root.render(
      painted ? (
        <ArrivingRow data-message-row="" arrived={arrived} measure={measure}>
          {WORDS}
        </ArrivingRow>
      ) : null,
    );
  });
}

/** When the arrival was turned off, on the page's clock, or null while it still counts. */
let forgotten: number | null = null;

/** The scene's steps. */
export function messageFade(root: Root) {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  return {
    /**
     * A message arrives and its row paints `paintAfter` ms later, as a row does while a
     * conversation opens; the store forgets the arrival on its own clock. Resolves once the row has
     * painted, or at once when it paints at once.
     */
    arrive: async (paintAfter: number) => {
      render(root, false, false);
      forgotten = null;
      let painted = false;
      let arrived = true;
      forgetArrivals(["message"], () => {
        arrived = false;
        forgotten = performance.now();
        if (painted) render(root, true, false);
      });
      if (paintAfter > 0) await wait(paintAfter);
      painted = true;
      render(root, true, arrived);
    },
    /** Turns the shown row's arrival off now, as a store that forgets it early would. */
    forget: () => {
      forgotten = performance.now();
      render(root, true, false);
    },
    forgotten: () => forgotten,
  };
}
