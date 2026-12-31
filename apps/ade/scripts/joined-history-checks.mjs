// What a joined agent said before its newest page is read as the reader goes up (pli_91375aeb). The
// app read only that page, and the lead's rows stood over what was left out with nothing said.
/* global document -- handed to the page */
import assert from "node:assert/strict";

import {
  BACK_TOLERANCE,
  FOLLOWED_MS,
  followRows,
  LATE_MS,
  measured,
  ROWS,
  SHOWN_FIRST,
  wheelsUntil,
} from "./history-reader.mjs";

/** The joined agent's replies: three pages and a half. */
const REPLIES = 350;
/** What the lead said before all of them. */
const FIRST_MESSAGE = "Lead reply 0.";

/** Whether the view stands at the conversation's first message, with all the agent said read. */
const atFirstMessage = (page) =>
  page.evaluate(
    ([rows, first]) =>
      globalThis.__mainArea.busyAgentWhole() &&
      document.querySelector('[role="log"]').scrollTop === 0 &&
      document.querySelector(rows)?.textContent.includes(first) === true,
    [ROWS, FIRST_MESSAGE],
  );

const readsBack = (settle, theme) => [
  `a joined agent's session is read back to its first message as the reader goes up, and no row goes back up (${theme})`,
  async (page) => {
    await page.evaluate(
      ([shown, look]) => globalThis.__mainArea.show(shown, look),
      [SHOWN_FIRST, theme],
    );
    await settle(page);
    await page.locator('[role="log"]').hover();
    await page.evaluate(
      (history) => globalThis.__mainArea.showBusyAgent(...history),
      [REPLIES, LATE_MS],
    );
    await settle(page);
    await measured(page);
    await followRows(page);
    const { reached, wheels } = await wheelsUntil(page, () => atFirstMessage(page));
    assert.ok(reached, `the reader stopped before the first message, after ${wheels} wheels`);
    await page.waitForTimeout(FOLLOWED_MS);
    const { back, frames } = await page.evaluate(() => globalThis.__readSeen);
    assert.ok(frames > 0, "no frame was followed");
    assert.ok(Math.max(0, ...back) <= BACK_TOLERANCE, `rows went back up ${back.join(", ")} px`);
    assert.ok(await atFirstMessage(page), "the first message did not stay at the top");
  },
];

export const joinedHistoryChecks = (settle) =>
  ["light", "dark"].map((theme) => readsBack(settle, theme));
