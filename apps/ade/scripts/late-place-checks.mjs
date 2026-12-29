// The live end while the page tells a place late. The app's WebKit scrolls on a thread of its own,
// which can tell once more the place the list just moved the view from. Playwright's WebKit does not
// scroll so, so these checks tell the page that place themselves, a frame after each of the list's
// writes. Taken for a reader's scroll up, it ended the following for good (pli_e70f1bdd).
/* global document, Element, KeyboardEvent, requestAnimationFrame, WheelEvent -- handed to the page */
import assert from "node:assert/strict";

/** How far above its end the view may stand and still follow it, as `END_PX` of the list. */
const END_PX = 4;
/** What happens at the live end, every few frames, and for how many frames the old place is told. */
const CHANGES = {
  "a reply that grows": { first: "growing", then: "grow", told: 1 },
  "tool lines that arrive": { first: "tool", then: "tool", told: 2 },
};
/** A swipe along wide code, in px a wheel event: sideways, with the slight rise a hand can give it. */
const SWIPE = { x: -20, y: -1 };
/** How far wide code is scrolled when it is swiped back, in px, by where the swipe leaves it. */
const CODE_ROOMS = {
  "with room left": 15_000,
  // Whole wheels of `SWIPE`, so the last one brings the code exactly to its start.
  "to its start": 100,
};
/**
 * Frames the code must stand still before a check reads its place or wheels again. The browser
 * scrolls on after a wheel or a write is sent: WebKit on Linux takes a wheel over two frames. A
 * wheel sent sooner can find the code at its start, where it scrolls the list and rightly ends the
 * following.
 */
const FRAMES_AT_REST = 3;
/** How many wheels turn down, one a frame, and at which of them a place above is told. */
const WHEELS_DOWN = { count: 30, toldAt: 6 };
/** How far above the end that place was in the two the installed app recorded, in px. */
const TOLD_ABOVE = [7, 49];
/** What turns the list down without end: a wheel, or a key held down. */
const TURNS_DOWN = ["wheel", "key"];
/**
 * A reader taken up with no wheel, as by the scroll bar, while the list is still turned down: how
 * far, how many turns come after it, and in how many frames from the last one the jump must show. Past
 * `FRAMES_TOLD` turns the scroll's own event comes too early to be judged by.
 */
const DRAGGED_UP = { px: 200, turnsAfter: 12, frames: 10 };
/** How far up the reader scrolls on each frame, in px, and on how many. */
const SCROLLED_UP = { step: 1, frames: 40 };

/**
 * Lets `change` happen at the live end while each place the list moves the view from is told again
 * a frame later. `up` is how the reader scrolls meanwhile, or null when they do not. Answers how
 * often an old place was told, how far above its end the view stands after it, and whether the list
 * still follows its end.
 */
const changeWhileToldLate = (page, change, up) =>
  page.evaluate(
    async ([{ first, then, told }, reader]) => {
      const EACH = 11;
      const TIMES = 9;
      const log = document.querySelector('[role="log"]');
      const { arrive, grow } = globalThis.__mainArea;
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const { get, set } = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
      const stands = () => get.call(log);
      let old = null;
      let tellings = 0;
      Object.defineProperty(log, "scrollTop", {
        configurable: true,
        get: () => old ?? stands(),
        set: (top) => {
          set.call(log, top);
        },
      });
      const tell = async (place, moved) => {
        await frame();
        // The view moved on, so its own scroll tells where it stands.
        if (stands() !== moved) return;
        old = place;
        tellings += 1;
        log.dispatchEvent(new Event("scroll"));
        for (let frames = 0; frames < told; frames += 1) await frame();
        if (old !== place) return;
        old = null;
        log.dispatchEvent(new Event("scroll"));
      };
      log.scrollBy = (by) => {
        const before = log.scrollTop;
        Element.prototype.scrollBy.call(log, by);
        old = null;
        if (stands() - before >= 1) void tell(before, stands());
      };
      let next = 50_000;
      arrive(first, next);
      for (let frames = 1; frames <= EACH * TIMES; frames += 1) {
        await frame();
        // The reader starts once the list follows what happens.
        if (reader !== null && frames > EACH * 2 && frames <= EACH * 2 + reader.frames)
          set.call(log, stands() - reader.step);
        if (frames % EACH !== 0) continue;
        if (then === "grow") grow(next);
        else arrive(then, (next += 1));
      }
      for (let frames = 0; frames < 30; frames += 1) await frame();
      return {
        tellings,
        above: log.scrollHeight - log.clientHeight - stands(),
        follows: log.dataset.live !== undefined,
      };
    },
    [change, up],
  );

/**
 * Turns the wheel up by exactly as much as a growing reply just moved the view, then lets the reply
 * grow again. Answers how far that growth moved the view the reader had scrolled.
 */
const wheelUpToWhereItWas = (page) =>
  page.evaluate(async () => {
    const log = document.querySelector('[role="log"]');
    const { arrive, grow } = globalThis.__mainArea;
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const frames = async (count) => {
      for (let passed = 0; passed < count; passed += 1) await frame();
    };
    const REPLY = 50_000;
    /** Grows the reply, and waits for the frame that shows it. */
    const growAndShow = async () => {
      const length = log.scrollHeight;
      grow(REPLY);
      for (let waited = 0; waited < 60 && log.scrollHeight === length; waited += 1) await frame();
    };
    arrive("growing", REPLY);
    await frames(30);
    const before = log.scrollTop;
    await growAndShow();
    // The list ends its own scroll once its end has held still for two frames.
    await frames(2);
    const moved = log.scrollTop - before;
    log.dispatchEvent(new WheelEvent("wheel", { deltaY: -moved, bubbles: true }));
    log.scrollTop = before;
    // The scroll is heard before the next frame's callbacks.
    await frame();
    const length = log.scrollHeight;
    await growAndShow();
    await frames(10);
    return { moved, grew: log.scrollHeight - length, took: log.scrollTop - before };
  });

/**
 * Turns the wheel down at the live end, once a frame, and tells the page a place `up` px above it
 * for one frame on the way, as the installed app's WebKit did when a wheel turned down anew
 * (pli_97a43161). Answers in how many frames "Jump to latest" was drawn, and whether the list still
 * follows its end.
 */
const wheelDownPastPlaceAbove = (page, up) =>
  page.evaluate(
    async ([by, wheels, toldAt]) => {
      const log = document.querySelector('[role="log"]');
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const { get, set } = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
      let above = 0;
      Object.defineProperty(log, "scrollTop", {
        configurable: true,
        get: () => get.call(log) - above,
        set: (top) => {
          set.call(log, top);
        },
      });
      let jumps = 0;
      for (let turned = 0; turned < wheels; turned += 1) {
        log.dispatchEvent(new WheelEvent("wheel", { deltaY: 40, bubbles: true }));
        if (turned === toldAt || turned === toldAt + 1) {
          above = turned === toldAt ? by : 0;
          log.dispatchEvent(new Event("scroll"));
        }
        await frame();
        if (document.querySelector('main [data-arrival="rise"] button') !== null) jumps += 1;
      }
      return { jumps, follows: log.dataset.live !== undefined };
    },
    [up, WHEELS_DOWN.count, WHEELS_DOWN.toldAt],
  );

/**
 * Takes the view up once with no wheel while `by` goes on turning the list down, once a frame, and
 * then lets everything rest. Answers how many frames after the last turn "Jump to latest" is in the
 * page, or null, and how far above its end the view then stands.
 */
const dragUpUnderTurnsDown = (page, by) =>
  page.evaluate(
    async ({ px, turnsAfter, frames, by }) => {
      const log = document.querySelector('[role="log"]');
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
      const turnDown = async () => {
        log.dispatchEvent(
          by === "wheel"
            ? new WheelEvent("wheel", { deltaY: 4, bubbles: true })
            : new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
        );
        await frame();
      };
      await turnDown();
      log.scrollTop -= px;
      for (let turned = 0; turned < turnsAfter; turned += 1) await turnDown();
      let shown = null;
      for (let passed = 0; passed <= frames && shown === null; passed += 1) {
        if (document.querySelector('main [data-arrival="rise"] button') !== null) shown = passed;
        await frame();
      }
      return { shown, above: log.scrollHeight - log.clientHeight - log.scrollTop };
    },
    { ...DRAGGED_UP, by },
  );

/** Puts `code` at `back`, unless that is null, and answers where it stands once it is at rest. */
const restsAt = (code, back) =>
  code.evaluate(
    async (element, [back, frames]) => {
      if (back !== null) element.scrollLeft = back;
      let place = element.scrollLeft;
      for (let still = 0; still < frames; still += 1) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        if (element.scrollLeft === place) continue;
        place = element.scrollLeft;
        still = -1;
      }
      return place;
    },
    [back, FRAMES_AT_REST],
  );

/**
 * Swipes wide code inside the list, scrolled by `room`, back toward its start and no further, again
 * and again while `change` happens at the live end and old places are told. The wheel is the
 * browser's own, so the browser says what it scrolls. Answers as `changeWhileToldLate`, with how
 * often the code came to its start, and how far the last swipe took it.
 */
const changeWhileSwiped = async (page, change, room) => {
  await page.evaluate((room) => {
    const code = document.createElement("pre");
    code.id = "wide-code";
    code.style.cssText = "position: absolute; margin: 0; width: 500px; overflow-x: auto;";
    const line = document.createElement("span");
    line.style.cssText = `display: block; height: 160px; width: calc(100% + ${room}px)`;
    code.append(line);
    // Stands in the view wherever the list scrolls, and takes no room there.
    const holder = document.createElement("div");
    holder.style.cssText = "position: sticky; z-index: 1; top: 200px; height: 0";
    holder.append(code);
    document.querySelector('[role="log"]').prepend(holder);
  }, room);
  const code = page.locator("#wide-code");
  const putBack = async () =>
    assert.equal(await restsAt(code, room), room, "the code is not where it is swiped from");
  await putBack();
  await code.hover();
  let changing = true;
  const changed = changeWhileToldLate(page, change, null).finally(() => (changing = false));
  let swiped = 0;
  let starts = 0;
  while (changing) {
    for (let left = room; changing && left > 0; left += SWIPE.x)
      await page.mouse.wheel(SWIPE.x, SWIPE.y);
    const left = await restsAt(code, null);
    swiped = room - left;
    if (left > 0) continue;
    starts += 1;
    await putBack();
  }
  return { ...(await changed), swiped, starts };
};

/** Each check by its name; `open` shows a conversation at rest at its end. */
export const latePlaceChecks = (theme, open) => [
  [
    `a wheel up by as much as the list just moved leaves the live end, in ${theme}`,
    async (page) => {
      await open(page);
      const { moved, grew, took } = await wheelUpToWhereItWas(page);
      assert.ok(moved > END_PX && grew > 0, `${theme}: the reply moved ${moved} px, grew ${grew}`);
      assert.equal(took, 0, `${theme}: the reply took the reader ${took} px down`);
    },
  ],
  ...TOLD_ABOVE.map((up) => [
    `a wheel down at the live end never shows the jump though a place ${up} px up is told, in ${theme}`,
    async (page) => {
      await open(page);
      const { jumps, follows } = await wheelDownPastPlaceAbove(page, up);
      assert.equal(jumps, 0, `${theme}: "Jump to latest" was drawn in ${jumps} frames`);
      assert.ok(follows, `${theme}: the view left its live end`);
    },
  ]),
  ...TURNS_DOWN.map((by) => [
    `a reader dragged up while a ${by} turns down is shown the jump once it rests, in ${theme}`,
    async (page) => {
      await open(page);
      const { shown, above } = await dragUpUnderTurnsDown(page, by);
      assert.ok(shown !== null, `${theme}: no jump, with the view ${above} px above its end`);
      assert.equal(above, DRAGGED_UP.px, `${theme}: the view was moved from the reader's place`);
    },
  ]),
  ...Object.entries(CHANGES).flatMap(([what, change]) => [
    [
      `the view keeps its live end under ${what} while the page tells old places, in ${theme}`,
      async (page) => {
        await open(page);
        const { tellings, above, follows } = await changeWhileToldLate(page, change, null);
        assert.ok(tellings > 0, `${theme}: no old place was told`);
        assert.ok(
          follows && above <= END_PX,
          `${theme}: the view stands ${above} px above its end after ${tellings} old places`,
        );
      },
    ],
    ...Object.entries(CODE_ROOMS).map(([where, room]) => [
      `a swipe along wide code, ${where}, keeps the live end under ${what} while the page tells old places, in ${theme}`,
      async (page) => {
        await open(page);
        const { tellings, above, follows, swiped, starts } = await changeWhileSwiped(
          page,
          change,
          room,
        );
        assert.ok(tellings > 0, `${theme}: no old place was told`);
        assert.ok(swiped > 0, `${theme}: the swipe did not move the code`);
        assert.equal(
          starts > 0,
          where === "to its start",
          `${theme}: at its start ${starts} times`,
        );
        assert.ok(
          follows && above <= END_PX,
          `${theme}: the view stands ${above} px above its end after a swipe of ${swiped} px`,
        );
      },
    ]),
    [
      `a reader who scrolls up slowly leaves ${what} while the page tells old places, in ${theme}`,
      async (page) => {
        await open(page);
        const { above, follows } = await changeWhileToldLate(page, change, SCROLLED_UP);
        assert.ok(
          !follows && above >= SCROLLED_UP.step * SCROLLED_UP.frames - END_PX,
          `${theme}: the reader was kept ${above} px above the end`,
        );
      },
    ],
  ]),
];
