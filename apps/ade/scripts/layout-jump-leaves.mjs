// The scroll check's scene of the jump's own leaving (ADE motion, "Following the stream";
// pli_c56ccb77): "Jump to latest" leaves once the view is live, even when it leaves while its fill
// still moves under the pointer. A leaving that waited on that fill stayed on screen for good: the
// leaving's `inert` ended the hover, the fill's transition was cancelled and never finished, and
// the button stayed, leaving and inert, until the room closed.
/* global document -- handed to the page */
import assert from "node:assert/strict";

import { readBackAndReconnect } from "./layout-read-back.mjs";
import { REST_READ_MS } from "./layout-reader-frames.mjs";

/** The jump and its place in the dock, with how many of the place's layers still leave. */
const theJump = (page) =>
  page.evaluate(() => {
    const buttons = [...document.querySelectorAll("button")].filter((button) =>
      /Jump to latest/u.test(button.textContent ?? ""),
    );
    return {
      buttons: buttons.length,
      leaving: document.querySelectorAll("[data-live] [data-leaving], [data-leaving] button")
        .length,
      live: document.querySelector("[data-live]") !== null,
    };
  });

export const jumpLeavesChecks = {
  "a jump to the latest leaves once the view is live, though it leaves while its fill moves under the pointer":
    async (page) => {
      await page.evaluate(() => globalThis.__layout.earlier());
      await page.waitForSelector('[role="log"] [data-index]');
      await page.waitForTimeout(800);
      assert.ok(
        await readBackAndReconnect(page),
        "the window never ended before the live end after a reconnect",
      );
      await page.waitForTimeout(REST_READ_MS);
      await page.evaluate(() => globalThis.__layout.earlierHoldLatest());
      const jump = page.getByRole("button", { name: "Jump to latest" });
      const box = await jump.boundingBox();
      assert.ok(box !== null, "the jump shows no box to point at");
      // The jump is pressed without the pointer, so the pointer's entry starts the fill's
      // transition only now; the newest page lands while it runs, as a page the session host
      // answers at once does, and the jump starts its leaving under the moving fill.
      await jump.evaluate((button) => button.click());
      assert.ok(
        await page.evaluate(() => globalThis.__layout.earlierLatestAsked()),
        "the jump asked for no newest page",
      );
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      assert.ok(
        await page.evaluate(() => globalThis.__layout.earlierLandLatest()),
        "no newest page waited to land",
      );
      await page.waitForTimeout(REST_READ_MS);
      const after = await theJump(page);
      assert.deepEqual(
        after,
        { buttons: 0, leaving: 0, live: true },
        `the jump stayed after its leaving: ${JSON.stringify(after)}`,
      );
    },
};
