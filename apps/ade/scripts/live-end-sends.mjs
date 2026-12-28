// A message sent from far above the live end of the main area harness: the conversation goes to its
// end and shows it, whenever it arrives on the way there.
/* global document -- handed to the page */
import assert from "node:assert/strict";

import { FOLLOWED_MS, ROWS } from "./live-end-arrivals.mjs";
import { MEASURING_LIMIT_MS, settle } from "./page-settle.mjs";

/** A conversation longer than the window keeps (`MAX_WINDOW_ITEMS`), so what is read back fills it. */
const FULL = 900;
const PAGES_UP_PX = 600;
const PAGES_UP = 12;
/** The least the reader stands above the end before the message is sent, in px. */
const READS_ABOVE_PX = 3_000;
/** When the message is sent, by which the page names it. */
const SENT_AT = 10_000;

/**
 * Reads several pages up a full window, then sends a message by `call` of the harness's page.
 * Answers whether it shows above the dock, and how far above the end the view rests. The window has
 * every row before the reader wheels: one still waiting to be measured is not in the list yet, and
 * on a slow runner all the wheels came before it and ended at the list's top, 2,743 px up.
 *
 * It is read once the message has come, not a fixed time after the send. The message comes with the
 * jump's scroll, which the page tells in its next frame. When that frame came later than the fixed
 * time, the view stood at the end with no message sent yet, and that read as one out of view
 * (pli_0edf5a6a).
 */
const sendFromAbove = async (page, theme, call) => {
  await page.evaluate(([items, shown]) => globalThis.__mainArea.show(items, shown), [FULL, theme]);
  await settle(page, { limit: MEASURING_LIMIT_MS });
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
  await page.evaluate(([name, at]) => globalThis.__mainArea[name](at), [call, SENT_AT]);
  await page.waitForFunction((at) => globalThis.__mainArea.came(at), SENT_AT);
  await page.waitForTimeout(FOLLOWED_MS);
  await settle(page);
  const shows = await page.evaluate(
    ([rows, at]) => {
      const sent = [...document.querySelectorAll(rows)].find((row) =>
        row.textContent.includes(`Message ${at}`),
      );
      const dock = document.querySelector("textarea").getBoundingClientRect().top;
      return sent !== undefined && sent.getBoundingClientRect().bottom <= dock;
    },
    [ROWS, SENT_AT],
  );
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
      assert.ok(read > READS_ABOVE_PX, `${theme}: the reader stood ${read} px above the end`);
      assert.ok(shows, `${theme}: the sent message is out of view, ${rest} px above the end`);
      assert.ok(rest < 1, `${theme}: the view rests ${rest} px above the end`);
    },
  ]);
