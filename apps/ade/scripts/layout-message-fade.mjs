// The layout check's arriving message (ADE motion, "A message arrives live"): a message's fade, once
// started, runs to its end. The store counts an arrival for `ARRIVAL_MS` from when the message came,
// not from when its row paints, and `useItemFade` cancelled the fade when the count ended, so a row
// painted late while a conversation opened jumped to its place mid-fade (owner, 2026-12-09;
// pli_3b8112ba). A row that paints only after the count ended is loaded history and stays still.
/* global document, getComputedStyle -- handed to the page */
import assert from "node:assert/strict";

/**
 * Plays one arrival on the real `ArrivingRow` and reads how its fade ended: the row paints
 * `paintAfter` ms after the message came, and, with `forgetAfter`, its arrival is turned off that
 * many ms after it painted.
 */
const playArrival = (page, step) =>
  page.evaluate(async ({ paintAfter, forgetAfter }) => {
    const scene = globalThis.__layout.messageFade;
    await scene.arrive(paintAfter);
    const row = document.querySelector("[data-message-row]");
    const fades = row
      .getAnimations()
      .filter((animation) =>
        animation.effect.getKeyframes().some((frame) => frame.opacity !== undefined),
      );
    if (fades.length === 0) return { fades: 0 };
    if (forgetAfter !== undefined) setTimeout(() => scene.forget(), forgetAfter);
    const end = await new Promise((resolve) => {
      fades[0].addEventListener("cancel", () => resolve("cancelled"));
      fades[0].addEventListener("finish", () => resolve("finished"));
    });
    return {
      fades: fades.length,
      end,
      forgotten: scene.forgotten(),
      endedAt: performance.now(),
      opacity: getComputedStyle(row).opacity,
    };
  }, step);

/** Asserts that the one fade ran to its end and that the arrival was turned off while it ran. */
const ranToItsEnd = (result, message) => {
  assert.equal(result.fades, 1, `${message}: ${JSON.stringify(result)}`);
  assert.equal(result.end, "finished", `${message}: the fade was ${result.end}`);
  assert.ok(
    result.forgotten !== null && result.forgotten < result.endedAt,
    `${message}: the arrival was not turned off while the row faded, so nothing was checked`,
  );
  assert.equal(result.opacity, "1", `${message}: the row ended at ${result.opacity}`);
};

/** The checks; each opens the layout page itself. */
export const messageFadeChecks = {
  "a message row painted late fades to its end after the store forgets its arrival": async (
    page,
  ) => {
    // Painted 150 ms after the message came, the row fades until 350 ms; the store forgets the
    // arrival at 250 ms.
    ranToItsEnd(await playArrival(page, { paintAfter: 150 }), "a late row's fade was cut");
  },
  "a message whose arrival turns off mid-fade fades to its end": async (page) => {
    ranToItsEnd(
      await playArrival(page, { paintAfter: 0, forgetAfter: 80 }),
      "a fade was cut when its arrival turned off",
    );
  },
  "a message row painted after its arrival was forgotten stays still": async (page) => {
    assert.deepEqual(
      await playArrival(page, { paintAfter: 400 }),
      { fades: 0 },
      "loaded history replayed an entrance",
    );
  },
};
