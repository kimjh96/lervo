// How floating glass comes and goes in a harness page: by its glass, never by an opacity, since
// WebKit draws no backdrop blur on an element whose own opacity, or a holder's, is below 1 (ADE
// motion, principle 13). Headless WebKit draws no blur either way, so this reads the opacities.
/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { settle } from "./page-settle.mjs";

/** Where a motion is held to be read: halfway through its 200 ms, far from both ends. */
const MIDWAY_MS = 100;

/** Reads every glass at the middle of its motion, as each motion starts, until `stopReading`. */
const startReading = (page) =>
  page.evaluate((midway) => {
    const reads = [];
    const read = () => {
      // The app holds a motion paused until its first frame (`startMotionsOnTheirFrame`).
      const moving = document
        .getAnimations()
        .filter(
          (animation) =>
            animation.playState !== "finished" &&
            Number.isFinite(animation.effect.getComputedTiming().endTime),
        );
      for (const animation of moving) {
        animation.pause();
        animation.currentTime = midway;
      }
      for (const glass of document.querySelectorAll("[data-glass]")) {
        let opacity = 1;
        for (let box = glass; box !== null; box = box.parentElement)
          opacity *= Number(getComputedStyle(box).opacity);
        const moves = moving.some((animation) => glass.contains(animation.effect.target));
        reads.push({ words: glass.textContent, opacity, moves });
      }
      for (const animation of moving) animation.play();
    };
    document.addEventListener("animationstart", read);
    globalThis.__stopReading = () => {
      document.removeEventListener("animationstart", read);
      return reads;
    };
  }, MIDWAY_MS);

const stopReading = (page) => page.evaluate(() => globalThis.__stopReading());

/**
 * Asserts that the glass each of `names` stands on moves as `act` runs, and that nothing fades it.
 * Glass that comes and glass that leaves can start in different frames, so it is read at each
 * motion's start. Motions are held at their middle there, so a slow runner reads what a fast one
 * does, and then go on until the page settles.
 */
export async function assertGlassNeverFades(page, names, scene, act) {
  await startReading(page);
  await act();
  await settle(page);
  const reads = await stopReading(page);
  for (const name of names) {
    const found = reads.filter(({ words }) => words.includes(name));
    assert.ok(found.length > 0, `${scene}: "${name}" stands on no glass as anything moves`);
    const lowest = Math.min(...found.map(({ opacity }) => opacity));
    assert.equal(
      lowest,
      1,
      `${scene}: the glass of "${name}" is at opacity ${lowest.toFixed(2)} halfway, so it has no blur`,
    );
    // The layer's own fade moves no glass, so this is read after the opacity it leaves.
    assert.ok(
      found.some(({ moves }) => moves),
      `${scene}: the glass of "${name}" stands still, so nothing was checked`,
    );
  }
}

/**
 * Asserts that the words on the glass `name` stands on stay whole in every frame as `act` takes the
 * glass away and brings it back in one task. A leaving turned around before it moved has nothing to
 * undo, so any frame that is not whole is the glass going out and coming in anew.
 */
export async function assertGlassStays(page, name, scene, act) {
  await page.evaluate((words) => {
    const frames = [];
    let reading = true;
    const read = () => {
      const glass = [...document.querySelectorAll("[data-glass]")].find((candidate) =>
        candidate.textContent.includes(words),
      );
      let opacity = glass === undefined ? 0 : 1;
      for (let box = glass?.firstElementChild ?? null; box !== null; box = box.parentElement)
        opacity *= Number(getComputedStyle(box).opacity);
      frames.push(opacity);
      if (reading) requestAnimationFrame(read);
    };
    read();
    globalThis.__stopReading = () => {
      reading = false;
      return frames;
    };
  }, name);
  await act();
  await settle(page);
  const frames = await stopReading(page);
  assert.ok(frames.length > 1, `${scene}: no frame was read`);
  const lowest = Math.min(...frames);
  assert.equal(lowest, 1, `${scene}: "${name}" went down to ${lowest.toFixed(2)} and came back`);
}
