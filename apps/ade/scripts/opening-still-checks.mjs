// The checks of what a conversation learns after its rows were read, which `check-main-area.mjs`
// runs. The names of who speaks come with the project's list of agents, and what the session holds
// past its saved page comes with the live page. Each came after the conversation showed and carried
// every row in view up by its own height in one frame, which the owner saw as one twitch some time
// after opening (pli_064d5f30).
/* global document, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { holdArrival, openedTheirSpace } from "./live-end-row-openings.mjs";

/** How many agents speak in the room, and how many rows each one's page brings. */
const AGENTS = 3;
const ROWS = 40;
/** How late a part comes: on the conversation just shown, and once every row above it has landed. */
const LATE_MS = [300, 900];
/** How long the page is watched past the late part: past an entrance and the end of a move. */
const WATCHED_MS = 700;
/** How many rows the live page holds after the saved ones. */
const ADDED = 3;

/** The rows of one agent's page, made between those of the others; the last one still grows. */
const lane = (agent, rows) =>
  Array.from({ length: rows }, (_, at) => ({
    kind: "agent_message",
    itemId: `item_${agent}_${at}`,
    createdAtMs: at * AGENTS + agent,
    state: agent === 0 && at === rows - 1 ? "streaming" : "complete",
    text: `Agent ${agent} names what row ${at} found. `.repeat(1 + ((at + agent) % 5)),
  }));

/** Opens a conversation, brings `parts` in turn, and returns the moves its record kept. */
const movesOf = (page, theme, parts) =>
  page.evaluate(
    async ([mode, calls, watched]) => {
      const driver = globalThis.__mainArea;
      const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      driver.open(mode);
      for (const [after, name, ...given] of calls) {
        await pause(after);
        driver[name](...given);
      }
      await pause(watched);
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
      const shown = document.querySelectorAll('[role="log"] [data-index]').length;
      return { moves: driver.takeMoves(), shown };
    },
    [theme, parts, WATCHED_MS],
  );

export const openingStillChecks = (theme) =>
  LATE_MS.flatMap((late) => [
    [
      `no row moves as the agents' names come ${late} ms after their pages, in ${theme}`,
      async (page) => {
        const lanes = Array.from({ length: AGENTS }, (_, agent) => lane(agent, ROWS));
        const { moves, shown } = await movesOf(page, theme, [
          [0, "awaitNames"],
          [0, "bringLanes", lanes],
          [late, "nameLanes", AGENTS],
        ]);
        assert.ok(shown > 0, `${theme}: the conversation never showed`);
        assert.deepEqual(moves, [], `${theme}: the names left ${JSON.stringify(moves)}`);
      },
    ],
    [
      `what a live page adds ${late} ms after the saved rows opens its space, in ${theme}`,
      async (page) => {
        const rows = lane(1, ROWS + ADDED);
        await page.evaluate(
          async ([mode, saved, after]) => {
            globalThis.__mainArea.open(mode);
            globalThis.__mainArea.bringLanes([saved]);
            await new Promise((resolve) => setTimeout(resolve, after));
          },
          [theme, rows.slice(0, ROWS), late],
        );
        // Held at set moments of the entrance: how far one frame carries the rows is the machine's
        // speed, and a runner that dropped two frames failed that (CI run 52686238103).
        openedTheirSpace(theme, await holdArrival(page, [["resumeWith", rows]]));
      },
    ],
  ]);
