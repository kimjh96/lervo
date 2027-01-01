// What reaches a conversation while it fades in, which `check-live-end.mjs` runs (ADE motion, "Changing
// views"). A row that came 30 to 150 ms after the press opened under the fade and pushed the messages
// the person had just begun to see up to 115 px (pli_905beb79). Nothing in the new view changes height
// until its fade ends; what came then opens at once, as an arrival does. The app's own view runs here,
// with a session host the check speaks for, and each message is sent by how much of the view shows.
/* global document, Element, getComputedStyle, MutationObserver, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

/** How many messages the conversations hold: past the view, and more than land at once. */
const LONG = 60;
/** How much of the new view shows as the first thing reaches it, and how often a busy one hears more. */
const SHOWN = 0.05;
const BUSY_MS = 30;
const BUSY_TIMES = 5;
/** Followed past the fade for what opens after it, in ms, and given up on a fade that never begins. */
const FOLLOWED_MS = 900;
const GIVEN_UP_MS = 8_000;
/** How far a thing may stand from its place, in px: a layout's own error. */
const SAME_PX = 0.05;
/**
 * How many frames of a fade are read at least, and how many changes are made for one that has them. A
 * runner without a graphics device builds what draws the first change as it fades, and drew fewer.
 */
const FADE_FRAMES = 3;
const TAKES = 3;
/** How far the rows go up at least for what opens after the fade. */
const OPENS_PX = 10;

/**
 * Changes to another conversation, tells it each of `told` once a part of it shows, and reads, after
 * each frame it shows in, how much of it shows and where its last row of before, the status line, and
 * the reply card stand. With `unseen`, all of it is told as soon as the view holds rows, before any
 * of it shows.
 */
const follow = (page, theme, told, unseen = false, take = 1) =>
  page.evaluate(
    async ([mode, things, count, shown, every, watched, patience, unseen, before, after]) => {
      const driver = globalThis.__mainArea;
      const frame = () => new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));
      const wait = (ms) => new Promise((done) => setTimeout(done, ms));
      driver.changeToTold(before, mode, count);
      await wait(watched);
      const frames = [];
      const arriving = () =>
        [...document.querySelectorAll("main [data-views] > *")].find(
          (each) => !each.hasAttribute("inert"),
        );
      const left = arriving();
      // Each distance the list writes before a frame has drawn it. The app's WebKit counts such a one
      // from the list's start, and a conversation was blank (pli_56123ff3). This one counts it right,
      // so the picture cannot tell.
      let early = 0;
      const { scrollBy } = Element.prototype;
      Element.prototype.scrollBy = function (...distance) {
        if (frames.length === 0 && !left.contains(this)) early += 1;
        return scrollBy.apply(this, distance);
      };
      const start = performance.now();
      let next = 0;
      let due = 0;
      let ended = null;
      let row = null;
      let toldUnseen = false;
      const rowsCame = new MutationObserver(() => {
        const view = arriving();
        if (view === left || !view?.querySelector('[role="log"] [data-index]')) return;
        rowsCame.disconnect();
        toldUnseen = getComputedStyle(view).opacity === "0" || view.hasAttribute("data-waits");
        for (; next < things.length; next += 1) driver.tell(after, count, things[next], next + 1);
      });
      if (unseen)
        rowsCame.observe(document.querySelector("main"), { childList: true, subtree: true });
      driver.changeToTold(after, mode, count);
      while (ended === null || performance.now() - ended < watched) {
        const now = performance.now();
        if (now - start > patience) break;
        const view = arriving();
        const list = view?.querySelector('[role="log"] > [data-placed]');
        // The newest row the view opens with, followed as itself: rows that land above renumber it.
        if (row === null || !view.contains(row))
          row = [...(list?.querySelectorAll("[data-index]") ?? [])].at(-1) ?? null;
        let opacity = row === null ? 0 : 1;
        for (let box = row; box !== null; box = box.parentElement)
          opacity *=
            getComputedStyle(box).visibility === "hidden" ? 0 : getComputedStyle(box).opacity;
        if (opacity > shown && next < things.length && now >= due) {
          driver.tell(after, count, things[next], next + 1);
          next += 1;
          due = now + every;
        }
        if (opacity > 0) {
          const top = (selector) =>
            view.querySelector(selector)?.getBoundingClientRect().top ?? null;
          const line = view.querySelector("[data-working-line]");
          frames.push({
            at: now - start,
            opacity,
            told: next,
            toldUnseen,
            early,
            fades: view.hasAttribute("data-enter"),
            row: row.getBoundingClientRect().top,
            height: row.getBoundingClientRect().height,
            card: top("textarea"),
            says: line?.querySelector('[class*="line"]') != null,
            rows: list.querySelectorAll("[data-index]").length,
          });
          if (ended === null && !view.hasAttribute("data-enter")) ended = now;
        }
        await frame();
      }
      Element.prototype.scrollBy = scrollBy;
      return frames;
    },
    [
      ...[theme, told, LONG, SHOWN, BUSY_MS, FOLLOWED_MS, GIVEN_UP_MS, unseen],
      ...[`before${take}`, `after${take}`],
    ],
  );

const fadingOf = (frames) => frames.filter((frame) => frame.fades);

/** Follows a change whose fade was drawn in frames enough to read, between two other conversations each. */
async function followDrawn(page, theme, told, unseen = false) {
  const drawn = [];
  for (let take = 1; take <= TAKES; take += 1) {
    const frames = await follow(page, theme, told, unseen, take);
    drawn.push(fadingOf(frames).length);
    if (drawn.at(-1) >= FADE_FRAMES) return frames;
  }
  return assert.fail(`${told[0]}, ${theme}: the fades were drawn in ${drawn.join(", ")} frames`);
}

const went = (frames, part) => {
  const places = frames.map((frame) => frame[part]);
  return Math.max(...places) - Math.min(...places);
};

/** Nothing the new view shows moves or changes height while it fades in. */
function assertStill(frames, scene) {
  const fading = fadingOf(frames);
  for (const part of ["row", "height", "card"])
    assert.ok(
      went(fading, part) <= SAME_PX,
      `${scene}: the ${part} went ${went(fading, part).toFixed(1)} px while the conversation faded in`,
    );
  const says = new Set(fading.map((frame) => frame.says));
  assert.equal(says.size, 1, `${scene}: the status line changed while the conversation faded in`);
}

/** What waited opens once the fade ended: the rows go up frame by frame, never back. */
function assertOpens(frames, scene) {
  const after = frames.filter((frame) => !frame.fades);
  const steps = after.slice(1).map((frame, at) => frame.row - after[at].row);
  const up = (after[0]?.row ?? 0) - (after.at(-1)?.row ?? 0);
  assert.ok(up >= OPENS_PX, `${scene}: what waited never opened (${up.toFixed(1)} px)`);
  assert.ok(
    steps.every((step) => step <= SAME_PX),
    `${scene}: the rows went back down by ${Math.max(...steps).toFixed(1)} px`,
  );
}

const SCENES = [
  ["a row", ["row"]],
  ["more of a reply", ["words"]],
  ["the agent's work", ["working"]],
  ["a question", ["question"]],
  ["one row after another", Array.from({ length: BUSY_TIMES }, () => "row")],
];

export const crossingArrivalsChecks = (theme) => [
  ...SCENES.map(([what, told]) => [
    `${what} that comes as a conversation fades in waits for the fade's end, in ${theme}`,
    async (page) => {
      const frames = await followDrawn(page, theme, told);
      const scene = `${what}, ${theme}`;
      assert.ok(
        frames.some((frame) => frame.fades && frame.told > 0),
        `${scene}: nothing reached the conversation while it faded in`,
      );
      assertStill(frames, scene);
      if (told[0] === "working")
        assert.ok(frames.at(-1).says, `${scene}: the line never said that the agent works`);
      else assertOpens(frames, scene);
    },
  ]),
  ...["row", "question"].map((told) => [
    `a ${told} that comes just before a conversation fades in lies in its place, in ${theme}`,
    async (page) => {
      const frames = await followDrawn(page, theme, [told], true);
      const scene = `a ${told} before the fade, ${theme}`;
      assert.ok(frames[0]?.toldUnseen, `${scene}: the conversation showed before it was told`);
      assertStill(frames, scene);
      const { early } = frames.at(-1);
      assert.equal(
        early,
        0,
        `${scene}: ${early} distances were written before a frame drew the list`,
      );
    },
  ]),
  [
    `what comes as a conversation fades in goes in at once under reduced motion, in ${theme}`,
    async (page) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      const frames = await follow(page, theme, ["row"]);
      const first = frames.find((frame) => frame.told > 0);
      const moved = frames.find((frame) => frame.row < frames[0].row - OPENS_PX);
      assert.ok(first !== undefined && moved !== undefined, `${theme}: the row never came`);
      assert.ok(
        moved.at - first.at < BUSY_MS * BUSY_TIMES,
        `${theme}: the row waited ${Math.round(moved.at - first.at)} ms`,
      );
    },
  ],
];
