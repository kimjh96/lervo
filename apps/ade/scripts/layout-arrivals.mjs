// The layout check's sidebar arrival (ADE motion, "Live changes move; loaded content does not"): a
// conversation that arrives enters with the arrival fade once, and switching to another project and
// back, which mounts the rows again, plays no second one. Until 2026-12-08 the workspace store kept
// every arrival while the conversation was listed, so each return replayed the fade.
/* global document -- handed to the page */
import assert from "node:assert/strict";

import { arrivalFades, keepArrivalFades } from "./arrival-fades.mjs";

/** Longer than an arrival's entrance and the project crossfade. */
const SETTLED_MS = 600;

/**
 * Asserts that exactly one arrival fade has started, and that it played on the new conversation's
 * row: a fade played on another element, such as the list around it, is no arrival of the row.
 */
const arrivedOnce = async (page, message = "the new conversation did not arrive once") => {
  const fades = await arrivalFades(page);
  assert.equal(fades.length, 1, `${message}: ${JSON.stringify(fades)}`);
  assert.equal(fades[0].tag, "LI", `${message}: the fade played on ${fades[0].tag}`);
  assert.ok(fades[0].text.includes("Arrived in one"), `${message}: ${fades[0].text}`);
};

/** The checks; each opens the layout page itself. */
export const arrivalChecks = {
  "a sidebar arrival plays once, not again after switching projects and back": async (page) => {
    await keepArrivalFades(page);
    await page.evaluate(() => globalThis.__layout.arrivals.load());
    await page.waitForTimeout(SETTLED_MS);
    assert.deepEqual(await arrivalFades(page), [], "the first load's conversations arrived");
    await page.evaluate(() => globalThis.__layout.arrivals.arrive());
    await page.waitForTimeout(SETTLED_MS);
    // The scene sees the new row arrive, so the check after the switch can fail.
    await arrivedOnce(page);
    await page.evaluate(() => globalThis.__layout.arrivals.show("prj_two"));
    await page.waitForTimeout(SETTLED_MS);
    await page.evaluate(() => globalThis.__layout.arrivals.show("prj_one"));
    await page.waitForTimeout(SETTLED_MS);
    await arrivedOnce(page, "switching projects and back replayed the arrival");
  },
  // A leaving row collapses its height in the same frame as its fade, and that animation names no
  // opacity. It once cleared the row's leaving, so a return from nothing counted as a second arrival
  // (Orin, pli_46100a74). The scene plays that order on one element, so no timing decides it.
  "a row returning from nothing is no arrival, whatever plays while it leaves": async (page) => {
    await keepArrivalFades(page);
    const counted = await page.evaluate(() => {
      const arrivals = () => globalThis.__arrivalFades.length;
      const row = document.createElement("li");
      document.body.append(row);
      row.animate([{ opacity: 1 }, { opacity: 0 }], 200);
      row.animate([{ height: "20px" }, { height: "0px" }], 200);
      row.animate([{ opacity: 0, offset: 0 }], 200);
      const returned = arrivals();
      // Once it has returned, a fade from nothing on the same row arrives again.
      row.animate([{ opacity: 0 }, { opacity: 1 }], 200);
      const replayed = arrivals();
      row.remove();
      return { returned, replayed };
    });
    assert.deepEqual(counted, { returned: 0, replayed: 1 }, "the counter misread a return");
  },
};
