// The checks of the names that come to a conversation which already shows, run by
// `check-main-area.mjs`. A conversation waits for the names of who speaks in it, until the last try
// for the project's agents failed. Its rows then show without speaker lines, and a later list that
// answers names every speaker. Those lines took their whole height in one frame, under a person who
// reads (pli_943f646f).
/* global document, getComputedStyle, NodeFilter, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { holdOpenings } from "./held-openings.mjs";
import { AGENTS, lane } from "./opening-still-checks.mjs";
import { scrollDrawn, settle } from "./page-settle.mjs";

const LOG = '[role="log"]';
const ROWS = 40;
/** Where the reader stands as the names come, in px above the end. */
const STANDS = [0, 120, 600];
/** How far off that place the scroll may rest, in px: it rests on whole pixels. */
const PLACED_PX = 1;
/** Where in its opening each line is held, as parts of the opening's time. */
const HELD_AT = [0, 0.5, 1];
/** The frames within which the lines have mounted. */
const MOUNT_FRAMES = 5;
/** How far a row in view may stand from its place while no line has opened yet, in px. */
const STILL_PX = 1;
/** The fewest rows and new lines in view that make a scene worth judging. */
const LEAST_ROWS = 4;
const LEAST_LINES = 2;

/**
 * Opens a room whose list of agents failed and stands the reader `up` px above the end. The list and
 * the reader's scroll come to rest first: while it scrolls, the list puts off making up for what
 * grows above the view, and a loaded runner still scrolled after a fixed wait (run 53013596033).
 */
async function standAbove(page, theme, up) {
  await page.evaluate(
    ([mode, lanes]) => {
      const driver = globalThis.__mainArea;
      driver.open(mode);
      driver.awaitNames();
      driver.bringLanes(lanes);
      driver.failNames();
    },
    [theme, Array.from({ length: AGENTS }, (_, agent) => lane(agent, ROWS))],
  );
  await settle(page);
  if (up === 0) return;
  const fromEnd = () =>
    page.locator(LOG).evaluate((log) => log.scrollHeight - log.clientHeight - log.scrollTop);
  const end = await fromEnd();
  await page.locator(LOG).evaluate((log, by) => log.scrollBy(0, -by), up);
  await scrollDrawn(page, LOG, 0);
  await settle(page);
  const stands = (await fromEnd()) - end;
  assert.ok(Math.abs(stands - up) <= PLACED_PX, `the reader stands ${stands} px above the end`);
}

/**
 * Names the speakers of the room `standAbove` opened, whose openings are held. Answers, for each part of the opening, how far the edges of the rows in view stand from where they were, the
 * most and the least, and how much taller those rows are together, and how many of them gained a
 * speaker line.
 */
const nameLate = (page) =>
  page.evaluate(
    async ([lanes, limits]) => {
      const driver = globalThis.__mainArea;
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const log = () => document.querySelector('[role="log"]');
      const view = log().getBoundingClientRect();
      const seen = [...log().querySelectorAll("[data-index]")].flatMap((row) => {
        const { top, bottom, height } = row.getBoundingClientRect();
        const names = row.textContent.split("Agent ").length;
        return bottom > view.top && top < view.bottom ? [{ row, top, bottom, height, names }] : [];
      });
      driver.nameLanes(lanes);
      for (let count = 0; count < limits.frames; count += 1) await frame();
      const held = [];
      for (const part of limits.parts) {
        globalThis.__openings.at(part);
        await frame();
        await frame();
        const now = seen.map(({ row }) => row.getBoundingClientRect());
        const went = now.flatMap((box, at) => [
          Math.abs(box.top - seen[at].top),
          Math.abs(box.bottom - seen[at].bottom),
        ]);
        held.push({
          part,
          most: Math.max(...went),
          least: Math.min(...went),
          grew: now.reduce((sum, box, at) => sum + box.height - seen[at].height, 0),
        });
      }
      const named = seen.filter(
        ({ row, names }) => row.textContent.split("Agent ").length > names,
      ).length;
      return { rows: seen.length, stayed: seen.every(({ row }) => row.isConnected), named, held };
    },
    [AGENTS, { frames: MOUNT_FRAMES, parts: HELD_AT }],
  );

/** What each row says in the scene of the mentions: a name, and words enough after it to wrap. */
const CALLS = "@Agent 1 has the fold and @Agent 2 reads it after. ".repeat(4);
/**
 * The page of one agent whose rows name others, the owner's messages among the lead's. The core's
 * line after a joined agent's turn backs "Agent 1" alone, so its "Agent 2" called nobody.
 */
const callingLane = (agent) => {
  const rows = lane(agent, ROWS).map((item, at) => ({
    ...item,
    ...(agent === 0 && at % 2 === 0 ? { kind: "user_message" } : {}),
    state: "complete",
    text: CALLS,
  }));
  if (agent === 0) return rows;
  return [
    ...rows,
    {
      kind: "lervo_notice",
      itemId: `item_${agent}_judged`,
      createdAtMs: ROWS * AGENTS + agent,
      state: "complete",
      code: "work_mentions",
      parameters: { turn: "true", mention0: "agt_room_1 pli_1" },
    },
  ];
};
/** How far a letter may stand from where it was once a name is found, in px: WebKit answers a
 * range's place in whole pixels, and the pill moved the words after a name by 4 px or more. */
const WORD_PX = 1;

/**
 * Gives the page what reads the names in its texts: `keep` notes where every letter of the rows in
 * view stands and answers how many names show, `compare` what became of those rows since, and `shown`
 * how the names of every text look now.
 */
const readsMentions = (page) =>
  page.evaluate(() => {
    const texts = () =>
      [...document.querySelectorAll('[role="log"] [data-index] p')].filter(
        (text) => text.textContent.includes("@Agent 1") && text.closest("[data-leaving]") === null,
      );
    // Where every letter stands in its own text, whatever nodes hold it.
    const places = (text) => {
      const from = text.getBoundingClientRect();
      const walk = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
      const found = [];
      for (let node = walk.nextNode(); node !== null; node = walk.nextNode())
        for (let at = 0; at < node.length; at += 1) {
          // A space draws nothing: only where its box starts changes as the name leaves its run.
          if (node.data[at] === " ") continue;
          const range = document.createRange();
          range.setStart(node, at);
          range.setEnd(node, at + 1);
          const { left, top } = range.getBoundingClientRect();
          found.push([left - from.left, top - from.top]);
        }
      return found;
    };
    const namesIn = (shown) =>
      shown.flatMap((text) =>
        [...text.querySelectorAll("span")]
          .filter((span) => /^@Agent \d$/u.test(span.textContent))
          .map((span) => {
            const look = getComputedStyle(span);
            return {
              plain: look.color === getComputedStyle(text).color,
              room: parseFloat(look.paddingInlineStart) + parseFloat(look.marginInlineStart),
              heavier: look.fontWeight !== getComputedStyle(text).fontWeight,
              unsent: span.dataset.unsent !== undefined,
              ringed: look.boxShadow !== "none",
              filled: look.backgroundColor !== "rgba(0, 0, 0, 0)",
            };
          }),
      );
    let rows = [];
    let before = [];
    const keep = () => {
      const view = document.querySelector('[role="log"]').getBoundingClientRect();
      rows = texts().filter((text) => {
        const { top, bottom } = text.getBoundingClientRect();
        return bottom > view.top && top < view.bottom;
      });
      before = rows.map(places);
      return namesIn(rows).length;
    };
    const compare = (word) => {
      const went = rows.flatMap((text, row) =>
        places(text).map(([left, top], at) => ({
          px: Math.max(Math.abs(left - before[row][at][0]), Math.abs(top - before[row][at][1])),
          row,
          at,
        })),
      );
      return {
        rows: rows.length,
        stayed: rows.every((text) => text.isConnected),
        moved: went.filter(({ px }) => px > word).length,
        farthest: went.reduce((most, each) => (each.px > most.px ? each : most), { px: 0 }),
        late: namesIn(rows),
      };
    };
    globalThis.__mentions = { keep, compare, shown: () => namesIn(texts()) };
  });

/**
 * Opens a room whose list of agents failed and whose rows name agents, then brings the names, and
 * opens the room again. Answers how many letters of the rows in view stand elsewhere in their text
 * once the names are found, the letter that went farthest, and how the names look then and when
 * opened again. Only the rows in view count: on a slow machine older rows still land above them, a
 * row out of view leaves the page, where its letters have no place, and one that comes then shows its
 * names as a conversation opened again does.
 */
async function findLate(page, theme) {
  const lanes = Array.from({ length: AGENTS }, (_, agent) => callingLane(agent));
  await readsMentions(page);
  await page.evaluate(
    ([mode, brought]) => {
      const driver = globalThis.__mainArea;
      driver.open(mode);
      driver.awaitNames();
      driver.bringLanes(brought);
      driver.failNames();
    },
    [theme, lanes],
  );
  await settle(page);
  const early = await page.evaluate(() => globalThis.__mentions.keep());
  await page.evaluate((count) => globalThis.__mainArea.nameLanes(count), lanes.length);
  await settle(page);
  const found = await page.evaluate((word) => globalThis.__mentions.compare(word), WORD_PX);
  await page.evaluate((mode) => globalThis.__mainArea.show("start", mode), theme);
  await settle(page);
  await page.evaluate(
    ([mode, brought]) => {
      globalThis.__mainArea.open(mode);
      globalThis.__mainArea.bringLanes(brought);
    },
    [theme, lanes],
  );
  await settle(page);
  return { ...found, early, again: await page.evaluate(() => globalThis.__mentions.shown()) };
}

const mentionsKeepTheirPlace = (theme) => [
  `a mention found after its text was painted moves no word until it is opened again, in ${theme}`,
  async (page) => {
    const { late, again, ...seen } = await findLate(page, theme);
    const { rows, stayed, early, moved } = seen;
    const told = `${theme}: ${JSON.stringify({ ...seen, late: late.slice(0, 3), again: again.slice(0, 3) })}`;
    assert.ok(
      rows >= LEAST_ROWS && early === 0 && late.length >= rows,
      `${told}: nothing to judge`,
    );
    assert.ok(
      late.some(({ unsent }) => unsent),
      `${told}: no name that called nobody`,
    );
    assert.ok(stayed, `${told}: a row in view left the list`);
    assert.equal(moved, 0, `${told}: letters stand elsewhere`);
    for (const { plain, room, heavier, filled, ringed } of late)
      assert.ok(
        !plain && room === 0 && !heavier && filled && !ringed,
        `${told}: not the pill that takes no room`,
      );
    assert.ok(again.length > 0, `${told}: no name when opened again`);
    for (const { room, heavier, filled } of again)
      assert.ok(room > 0 && heavier && filled, `${told}: not the pill when opened again`);
  },
];

export const lateNamesChecks = (theme) => [
  mentionsKeepTheirPlace(theme),
  ...STANDS.map((up) => [
    `names that come after their list failed open their lines, ${up} px above the end, in ${theme}`,
    async (page) => {
      await standAbove(page, theme, up);
      await holdOpenings(page);
      const { rows, stayed, named, held } = await nameLate(page);
      const told = `${theme}: ${JSON.stringify({ rows, stayed, named, held })}`;
      assert.ok(rows >= LEAST_ROWS && stayed, `${told}: too few rows in view to judge`);
      assert.ok(named >= LEAST_LINES, `${told}: too few speaker lines came`);
      const [start, half, end] = held;
      assert.ok(start.most <= STILL_PX, `${told}: a row in view went at once`);
      // The rows around it part, so one edge in view keeps its place: the end's, or the first row's.
      for (const { least } of held) assert.ok(least <= STILL_PX, `${told}: every row in view went`);
      assert.ok(
        half.grew > start.grew && half.grew < end.grew,
        `${told}: the lines were not on their way halfway through`,
      );
    },
  ]),
];
