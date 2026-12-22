// The room the layout check's long conversation keeps under its newest row for the dock (ADE motion,
// rule 5; audit 15). At the live end the conversation's end sits on the dock in the frame the dock
// grew: the room once followed the dock's height a frame late, since a resize observer set state,
// and the newest row slid under the card behind it. Away from the live end the room holds, so the
// dock's growth moves no row the reader holds. Replies keep arriving below that reader, and the
// list keeps no place for them, so the held row may stray by
// the fraction those writes leave, under `STILL_PX`; the dock's growth alone would move it by
// `GROW_PX` a frame.
//
// Each is read at the end of the frame that grew the dock, where the browser paints it: in a
// ResizeObserver made after the view's, on an element whose width changes every frame and on the
// list's content, and the frame's last read counts. The dock's own observer grows the room under
// the newest row, so the content's growth reaches observers in a second pass of the frame, where
// the view follows the end before this callback reads; the element's read comes in the first pass,
// before it. Read there, the room stood -3.7 and -4.4 px in frames the second pass read at 20.28
// and 19.64 px (2026-12-22).
/* global document, getComputedStyle, requestAnimationFrame, ResizeObserver, WheelEvent -- handed to the page */
import assert from "node:assert/strict";

import { STILL_PX } from "./layout-reader-steps.mjs";

/** How far apart two edges may stand and still count as one, the fraction a layout rounds. */
const TOUCH_PX = 0.5;
/** How much the dock grows each frame, and over how many frames. */
const GROW_PX = 24;
const GROW_FRAMES = 4;
/** How far the reader moves up from the live end before the dock grows. */
const AWAY_PX = 400;

/**
 * Grows the dock by `GROW_PX` a frame for `GROW_FRAMES` frames and reads, at the end of the frame
 * before and of each that grew it, the room between the newest row and the dock's top, and the top
 * of the row at the view's middle.
 */
const growDock = (page) =>
  page.evaluate(
    async ({ grow, frames }) => {
      const log = document.querySelector('[role="log"]');
      const dock = log.parentElement.lastElementChild;
      const middle = log.getBoundingClientRect().top + log.clientHeight / 2;
      const held = [...log.querySelectorAll("[data-index]")].find((row) => {
        const box = row.getBoundingClientRect();
        return box.top <= middle && box.bottom > middle;
      });
      // The dock grows by its content, as the reply's text grows it.
      const grown = document.createElement("div");
      dock.append(grown);
      const tick = document.createElement("div");
      tick.style.cssText = "position:fixed;top:0;left:0;height:1px;width:1px;pointer-events:none";
      document.body.append(tick);
      // Each frame's last read, by the frame: 0 before the dock grows.
      const reads = new Map();
      let current = 0;
      const observer = new ResizeObserver(() => {
        const newest = Array.from(log.querySelectorAll("[data-index]")).at(-1);
        reads.set(current, {
          room: dock.getBoundingClientRect().top - newest.getBoundingClientRect().bottom,
          held: held?.getBoundingClientRect().top ?? null,
        });
      });
      const frame = () => new Promise((done) => requestAnimationFrame(() => done()));
      await frame();
      observer.observe(tick);
      observer.observe(log.firstElementChild);
      await frame();
      for (let at = 1; at <= frames; at += 1) {
        await new Promise((done) =>
          requestAnimationFrame(() => {
            current = at;
            grown.style.blockSize = `${String(grow * at)}px`;
            tick.style.width = `${String(at + 1)}px`;
            done();
          }),
        );
        await frame();
      }
      observer.disconnect();
      tick.remove();
      grown.remove();
      const read = [];
      for (let at = 1; at <= frames; at += 1) if (reads.has(at)) read.push(reads.get(at));
      return {
        before: reads.get(0) ?? null,
        read,
        live: document.querySelector("[data-live]") !== null,
      };
    },
    { grow: GROW_PX, frames: GROW_FRAMES },
  );

/** The room the end keeps between the newest row and the dock, the design token's. */
const endGap = (page) =>
  page.evaluate(() =>
    Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--space-20")),
  );

/** Opens the long conversation at its live end. */
const openAtEnd = async (page) => {
  await page.evaluate(() => globalThis.__layout.earlier());
  await page.waitForSelector('[role="log"] [data-index]');
  await page.waitForTimeout(800);
};

/** The checks; each opens the layout page itself. */
export const dockRoomChecks = {
  "the conversation's end sits on the dock in the frame the dock grew": async (page) => {
    await openAtEnd(page);
    const gap = await endGap(page);
    assert.ok(Number.isFinite(gap), "the page has no --space-20 token to read the end's room by");
    const found = await growDock(page);
    assert.equal(found.live, true, "the view left the live end while the dock grew");
    assert.equal(found.read.length, GROW_FRAMES, "a frame that grew the dock was not read");
    assert.notEqual(found.before, null, "the frame before the dock grew was not read");
    const off = [found.before, ...found.read].filter(
      ({ room }) => Math.abs(room - gap) >= TOUCH_PX,
    );
    assert.deepEqual(
      off.map(({ room }) => Math.round(room * 10) / 10),
      [],
      `the newest row stood off the dock in ${String(off.length)} of ${String(found.read.length + 1)} frames read as it grew, ${String(gap)} px expected`,
    );
  },
  "away from the live end the dock's growth moves no row": async (page) => {
    await openAtEnd(page);
    const log = page.locator('[role="log"]');
    await log.evaluate((element, away) => {
      element.dispatchEvent(new WheelEvent("wheel", { deltaY: -away, bubbles: true }));
      element.scrollTop -= away;
    }, AWAY_PX);
    await page.waitForTimeout(800);
    const found = await growDock(page);
    assert.equal(found.live, false, "the view followed the live end after the reader moved up");
    assert.equal(found.read.length, GROW_FRAMES, "a frame that grew the dock was not read");
    assert.notEqual(found.before?.held ?? null, null, "no row stood at the view's middle");
    const { held: start } = found.before;
    const moved = found.read.filter(({ held }) => Math.abs(held - start) >= STILL_PX);
    assert.deepEqual(
      moved.map(({ held }) => Math.round((held - start) * 10) / 10),
      [],
      `the row at the view's middle moved in ${String(moved.length)} of ${String(found.read.length)} frames that grew the dock`,
    );
  },
};
