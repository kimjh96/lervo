// The layout check's sidebar arrival (ADE motion, "Live changes move; loaded content does not"): a
// conversation that arrives enters with the arrival fade once, and switching to another project and
// back, which mounts the rows again, plays no second one. Until 2026-12-08 the workspace store kept
// every arrival while the conversation was listed, so each return replayed the fade.
/* global document -- handed to the page */
import assert from "node:assert/strict";

/** Longer than an arrival's entrance and the project crossfade. */
const SETTLED_MS = 600;

/** How many arrival fades have started since the page began counting. */
const arrivals = (page) => page.evaluate(() => globalThis.__arrivalFades);

/** The checks; each opens the layout page itself. */
export const arrivalChecks = {
  "a sidebar arrival plays once, not again after switching projects and back": async (page) => {
    await page.evaluate(() => {
      globalThis.__arrivalFades = 0;
      document.addEventListener("animationstart", (event) => {
        if (event.animationName === "lervo-arrive") globalThis.__arrivalFades += 1;
      });
    });
    await page.evaluate(() => globalThis.__layout.arrivals.load());
    await page.waitForTimeout(SETTLED_MS);
    assert.equal(await arrivals(page), 0, "the first load's conversations arrived");
    await page.evaluate(() => globalThis.__layout.arrivals.arrive());
    await page.waitForTimeout(SETTLED_MS);
    // The scene sees an arrival, so the count below can fail.
    assert.equal(await arrivals(page), 1, "the new conversation did not arrive once");
    await page.evaluate(() => globalThis.__layout.arrivals.show("prj_two"));
    await page.waitForTimeout(SETTLED_MS);
    await page.evaluate(() => globalThis.__layout.arrivals.show("prj_one"));
    await page.waitForTimeout(SETTLED_MS);
    assert.equal(await arrivals(page), 1, "switching projects and back replayed the arrival");
  },
};
