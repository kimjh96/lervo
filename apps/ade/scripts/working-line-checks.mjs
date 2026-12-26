// The working line stands where the conversation's next item would: one room under its last row that
// shows something, whatever that row is. `check-main-area.mjs` runs these checks.
/* global document, getComputedStyle -- handed to the page */
import assert from "node:assert/strict";

/**
 * The endings the harness lays out (`Ending` in its page): a notice that is over ends two of them,
 * so the end must skip it as it skips a silent mark (Orin on #1394).
 */
const ENDINGS = ["tools", "reply", "ended", "waiting", "waited", "stopping", "stopped"];
/** Half a device pixel at 2x, the step the compositor places a layer on. */
const ROOM_TOLERANCE = 0.25;

/**
 * The room from the conversation's last row to the working line's top, and the room a message and
 * a run of tool lines keep between them (`--space-20`), in px. A row holds only the room above it,
 * so it ends where its content does.
 */
const roomAboveLine = (page) =>
  page.evaluate(() => {
    // The conversation ends at its last row that shows something; a mark after it draws nothing.
    const rows = [...document.querySelectorAll("[data-index]:not([data-silent])")];
    // The list lays its rows out in their order, the newest last.
    const last = rows.at(-1);
    const end = last.getBoundingClientRect().bottom;
    const room = parseFloat(getComputedStyle(last).getPropertyValue("--space-20"));
    // A scroll rests on a whole pixel, so a list of fractional height ends a part of one off.
    const view = last.closest('[role="log"]').getBoundingClientRect().bottom;
    const rest = view - document.querySelector("[data-list-end]").getBoundingClientRect().bottom;
    const line = document.querySelector("[data-working-line]").getBoundingClientRect().top;
    return { room, rest, above: line - end - rest };
  });

/** The checks in `theme`; `show` lays out a conversation that ends as named. */
export const workingLineChecks = (theme, show) => [
  [
    `the working line stands where the next item would, under tool lines, a reply, a reply whose turn ended, and a notice that is over, in ${theme}`,
    async (page) => {
      // One page through every ending: the last items change as well as grow, and the end stays.
      for (const ending of ENDINGS) {
        await show(page, ending);
        const { room, rest, above } = await roomAboveLine(page);
        assert.ok(
          Math.abs(rest) < 1,
          `${theme}: the list ends ${rest.toFixed(2)} px off under ${ending}`,
        );
        assert.equal(room, 20, `${theme}: space.20 reads ${room} px`);
        assert.ok(
          Math.abs(above - room) <= ROOM_TOLERANCE,
          `${theme}: the line stands ${above.toFixed(2)} px under ${ending}, not ${room} px`,
        );
      }
    },
  ],
];
