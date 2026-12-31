// The checks of the words after an answer a hook held (ADR-0985), which `check-main-area.mjs` runs:
// they stand behind one line, so the answer stays the last full message; the line opens each word at
// its own place, by pointer and by key, and closes them again; and words that arrive live join the
// line without a row of their own. Messages read before the held mark's page lands stay unfolded.
/* global document, getComputedStyle -- handed to the page */
import assert from "node:assert/strict";

import { settle } from "./page-settle.mjs";

const FIRST = "Next I read the record this fix belongs to.";
const SECOND = "The record is closed, and nothing else is open.";
const ANSWER = "The flaky test is fixed.";
/** The whole answer that `answerIsHeld` holds. */
const HELD_ANSWER =
  "The flaky test is fixed. It read the clock before the server had answered, so a slow run failed.\n\n- The test now waits for the answer itself.\n- 40 runs in a row passed.";
/** How much of a message each step of these checks writes, in characters: a few to a line. */
const STEP = 20;
/** A report newer than the answer, of several lines. */
const REPORT = "The run on the server ended.\n\n- 40 of 40 passed.\n- The record is closed.";
const REPORTED = "The run on the server ended.";
/** The call the agent ran between its two messages. */
const BETWEEN = "lervo work done";
/** Half a device pixel at 2x, the step the compositor places a layer on. */
const TOLERANCE = 0.5;
/** The rows of the turn `showHeldAnswer` adds. */
const TURN_ROWS = 9;

const drive = async (page, name, ...args) => {
  await page.evaluate(([call, given]) => globalThis.__mainArea[call](...given), [name, args]);
  await settle(page);
};
const line = (page, count) =>
  page.getByRole("button", {
    name: `${count} ${count === 1 ? "message" : "messages"} after the answer`,
  });
const seen = (page, text) => page.getByText(text).filter({ visible: true }).count();
/** Which of `texts` each row of the conversation shows, top to bottom, without the rows of none. */
const order = (page, texts) =>
  page.evaluate(
    (looked) =>
      [...document.querySelectorAll('[role="log"] [data-index]')].flatMap((row) => {
        const held = looked.filter((text) => row.textContent.includes(text));
        return held.length === 0 ? [] : [held];
      }),
    texts,
  );
/** The smallest pointer target the page's tokens name, in px. */
const smallestTarget = (page) =>
  page.evaluate(() =>
    parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--size-target-min")),
  );
/** How far a press at the middle of the line reaches from top to bottom, in whole px. */
const reach = (page) =>
  line(page, 2).evaluate((button) => {
    const { left, top, width, height } = button.getBoundingClientRect();
    const hits = (y) => button.contains(document.elementFromPoint(left + width / 2, y));
    const rows = Array.from({ length: Math.ceil(height) * 3 }, (_, px) => top - height + px);
    return rows.filter(hits).length;
  });
/** How many rows the conversation holds. */
const rowCount = (page) => page.locator('[role="log"] [data-index]').count();
/** The height of each of the last `count` rows, in px, oldest first. */
const heights = (page, count) =>
  page.evaluate(
    (last) =>
      [...document.querySelectorAll('[role="log"] [data-index]')]
        .slice(-last)
        .map((row) => row.getBoundingClientRect().height),
    count,
  );

/** Each check by its name; `open` shows a conversation at rest, whose end the turn takes. */
export const heldAnswerChecks = (theme, open) => [
  [
    `the words after a held answer stand behind one line that opens and closes, in ${theme}`,
    async (page) => {
      await open(page);
      await drive(page, "showHeldAnswer");
      assert.equal(await seen(page, ANSWER), 1, `${theme}: the held answer does not show`);
      assert.equal(await seen(page, FIRST), 0, `${theme}: a closed line shows its first message`);
      assert.equal(await seen(page, SECOND), 0, `${theme}: a closed line shows its second`);
      const [pressed, smallest] = [await reach(page), await smallestTarget(page)];
      assert.ok(pressed >= smallest, `${theme}: the line answers over ${pressed} px`);
      const closed = await heights(page, TURN_ROWS);
      await line(page, 2).click();
      await settle(page);
      assert.equal(await seen(page, FIRST), 1, `${theme}: the line did not open the first message`);
      assert.equal(await seen(page, SECOND), 1, `${theme}: the line did not open the second`);
      assert.deepEqual(
        await order(page, [ANSWER, FIRST, BETWEEN, SECOND]),
        [[ANSWER], [FIRST], [BETWEEN], [SECOND]],
        `${theme}: an opened message does not stand at its own place`,
      );
      await line(page, 2).press("Enter");
      await settle(page);
      assert.equal(await seen(page, FIRST), 0, `${theme}: the key did not close the first message`);
      assert.equal(await seen(page, SECOND), 0, `${theme}: the key did not close the second`);
      assert.deepEqual(await heights(page, TURN_ROWS), closed, `${theme}: closing left room open`);
    },
  ],
  [
    `words that arrive after a held answer join its line, in ${theme}`,
    async (page) => {
      await open(page);
      await drive(page, "answerIsHeld");
      await drive(page, "saysAfterHold", 0, "held_first", FIRST);
      assert.equal(await line(page, 1).count(), 1, `${theme}: the first message made no line`);
      const [before] = await heights(page, 1);
      await drive(page, "saysAfterHold", 1, "held_second", SECOND);
      assert.equal(await line(page, 2).count(), 1, `${theme}: the second message did not join`);
      assert.equal(await seen(page, SECOND), 0, `${theme}: a message that joined shows in full`);
      const [grown, joined] = await heights(page, 2);
      assert.ok(Math.abs(grown - before) <= TOLERANCE, `${theme}: the line grew to ${grown} px`);
      assert.equal(joined, 0, `${theme}: a message that joined holds ${joined} px of its own`);
    },
  ],
  [
    `a report of several lines after a held answer shows last, in ${theme}`,
    async (page) => {
      await open(page);
      await drive(page, "answerIsHeld");
      await drive(page, "saysAfterHold", 0, "held_first", FIRST);
      await drive(page, "saysAfterHold", 1, "held_report", REPORT);
      assert.equal(
        await line(page, 1).count(),
        1,
        `${theme}: the closing line did not stay folded`,
      );
      assert.deepEqual(
        await order(page, [ANSWER, FIRST, REPORTED]),
        [[ANSWER], [REPORTED]],
        `${theme}: the report is not the last message that shows`,
      );
      await drive(page, "saysAfterHold", 2, "held_second", SECOND);
      assert.equal(
        await line(page, 1).count(),
        2,
        `${theme}: the closing line below the report did not start a line of its own`,
      );
    },
  ],
  [
    `a line written after a held answer shows once a second line begins, in ${theme}`,
    async (page) => {
      await open(page);
      await drive(page, "answerIsHeld");
      await drive(page, "beginsAfterHold", 0, "held_report");
      const before = await rowCount(page);
      await drive(page, "writesAfterHold", "held_report", `${REPORTED}\n\n`);
      assert.equal(await rowCount(page), before, `${theme}: the first line took a row`);
      assert.equal(await line(page, 1).count(), 0, `${theme}: a line still written was counted`);
      await drive(page, "writesAfterHold", "held_report", "- 40 of 40");
      await drive(page, "writesAfterHold", "held_report", " passed.");
      assert.equal(await seen(page, REPORTED), 1, `${theme}: the report does not show`);
      assert.equal(await seen(page, "40 of 40 passed."), 1, `${theme}: the report stopped growing`);
      assert.equal(await line(page, 1).count(), 0, `${theme}: the report was counted`);
      await drive(page, "beginsAfterHold", 1, "held_first");
      await drive(page, "writesAfterHold", "held_first", FIRST);
      assert.equal(await seen(page, FIRST), 0, `${theme}: a line still written shows`);
      await drive(page, "saysAfterHold", 1, "held_first", FIRST);
      assert.equal(await line(page, 1).count(), 1, `${theme}: the ended line was not counted`);
      assert.equal(await seen(page, FIRST), 0, `${theme}: the ended line shows`);
    },
  ],
  [
    `a held answer that is written again shows once, in ${theme}`,
    async (page) => {
      await open(page);
      await drive(page, "answerIsHeld");
      await drive(page, "beginsAfterHold", 0, "held_again");
      for (let at = 0; at < HELD_ANSWER.length; at += STEP) {
        const written = HELD_ANSWER.slice(at, at + STEP);
        await drive(page, "writesAfterHold", "held_again", written);
        assert.equal(await seen(page, ANSWER), 1, `${theme}: it shows twice at ${at} characters`);
      }
      await drive(page, "saysAfterHold", 0, "held_again", HELD_ANSWER);
      assert.equal(await seen(page, ANSWER), 1, `${theme}: the answer shows twice`);
      assert.equal(await line(page, 1).count(), 1, `${theme}: the answer said again has no line`);
    },
  ],
  [
    `a message that repeats the first after a held answer leaves the line's room, in ${theme}`,
    async (page) => {
      await open(page);
      await drive(page, "answerIsHeld");
      await drive(page, "saysAfterHold", 0, "held_first", FIRST);
      const [before] = await heights(page, 1);
      await drive(page, "saysAfterHold", 1, "held_again", FIRST);
      assert.equal(await line(page, 2).count(), 1, `${theme}: the repeated message did not join`);
      const [kept, joined] = await heights(page, 2);
      assert.ok(Math.abs(kept - before) <= TOLERANCE, `${theme}: ${before} px became ${kept} px`);
      assert.equal(joined, 0, `${theme}: the repeated message holds ${joined} px of its own`);
    },
  ],
  [
    `messages already read stay unfolded when an earlier page brings the held mark, in ${theme}`,
    async (page) => {
      await open(page);
      await drive(page, "showAfterHold");
      assert.equal(await seen(page, FIRST), 1, `${theme}: the first message does not show`);
      assert.equal(await seen(page, ANSWER), 0, `${theme}: the answer shows before its page`);
      await drive(page, "heldPageLands");
      await page.getByText(ANSWER).filter({ visible: true }).waitFor();
      assert.equal(await seen(page, FIRST), 1, `${theme}: the page folded the first message`);
      assert.equal(await seen(page, SECOND), 1, `${theme}: the page folded the second message`);
      assert.equal(await line(page, 2).count(), 0, `${theme}: the page made a line of read words`);
    },
  ],
];
