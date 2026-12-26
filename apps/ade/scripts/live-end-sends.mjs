// A message sent from far above the live end of the main area harness: the conversation goes to its
// end and shows it, whenever it arrives on the way there.
/* global document -- handed to the page */
import assert from "node:assert/strict";

import { FOLLOWED_MS, ROWS } from "./live-end-arrivals.mjs";

/** A conversation longer than the window keeps (`MAX_WINDOW_ITEMS`), so what is read back fills it. */
const FULL = 900;
const PAGES_UP_PX = 600;
const PAGES_UP = 12;

/**
 * Reads several pages up a full window, then sends a message by `call` of the harness's page.
 * Answers whether it shows above the dock, and how far above the end the view rests.
 */
const sendFromAbove = async (page, theme, call) => {
  await page.evaluate(([items, shown]) => globalThis.__mainArea.show(items, shown), [FULL, theme]);
  const list = page.locator('[role="log"]');
  const { x, y, width, height } = await list.boundingBox();
  await page.mouse.move(x + width / 2, y + height / 2);
  for (let sent = 0; sent < PAGES_UP; sent += 1) {
    await page.mouse.wheel(0, -PAGES_UP_PX);
    await page.waitForTimeout(40);
  }
  await page.waitForTimeout(FOLLOWED_MS);
  const above = () => list.evaluate((log) => log.scrollHeight - log.clientHeight - log.scrollTop);
  const read = await above();
  await page.evaluate(([name, at]) => globalThis.__mainArea[name](at), [call, 10_000]);
  await page.waitForTimeout(FOLLOWED_MS);
  const shows = await page.evaluate((rows) => {
    const sent = [...document.querySelectorAll(rows)].find((row) =>
      row.textContent.includes("Message 10000"),
    );
    const dock = document.querySelector("textarea").getBoundingClientRect().top;
    return sent !== undefined && sent.getBoundingClientRect().bottom <= dock;
  }, ROWS);
  return { read, rest: await above(), shows };
};

/**
 * When the message arrives: once the jump has gone to the end, or between the jump's start and the
 * commit that goes there. A window full of what was read back takes no message in between, and the
 * jump had already asked whether it reached the end, so the message stayed out of view.
 */
const ARRIVES = { "after the jump": "send", "as the jump starts": "sendAtOnce" };

/** Each check by its name. */
export const sendChecks = (theme) =>
  Object.entries(ARRIVES).map(([when, call]) => [
    `a message sent from several pages up a full window, arriving ${when}, shows at the end, in ${theme}`,
    async (page) => {
      const { read, rest, shows } = await sendFromAbove(page, theme, call);
      assert.ok(read > 3_000, `${theme}: the reader stood ${read} px above the end`);
      assert.ok(shows, `${theme}: the sent message is out of view, ${rest} px above the end`);
      assert.ok(rest < 1, `${theme}: the view rests ${rest} px above the end`);
    },
  ]);
