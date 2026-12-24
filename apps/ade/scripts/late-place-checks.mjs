// The live end while the page tells a place late. The app's WebKit scrolls on a thread of its own,
// which can tell once more the place the list just moved the view from. Playwright's WebKit does not
// scroll so, so these checks tell the page that place themselves, a frame after each of the list's
// writes. Taken for a reader's scroll up, it ended the following for good (pli_e70f1bdd).
/* global document, Element, requestAnimationFrame, WheelEvent -- handed to the page */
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
/** Wide code scrolled this far has room for every swipe of a check. */
const CODE_ROOM_PX = 15_000;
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
 * Swipes along wide code inside the list for as long as `change` happens at the live end and old
 * places are told. The wheel is the browser's own, so the browser says what it scrolls. Answers as
 * `changeWhileToldLate`, with how far the code went.
 */
const changeWhileSwiped = async (page, change) => {
  await page.evaluate((room) => {
    const code = document.createElement("pre");
    code.id = "wide-code";
    code.style.cssText = "position: absolute; margin: 0; width: 500px; overflow-x: auto;";
    const line = document.createElement("span");
    line.style.cssText = `display: block; height: 160px; width: ${2 * room}px`;
    code.append(line);
    // Stands in the view wherever the list scrolls, and takes no room there.
    const holder = document.createElement("div");
    holder.style.cssText = "position: sticky; z-index: 1; top: 200px; height: 0";
    holder.append(code);
    document.querySelector('[role="log"]').prepend(holder);
    code.scrollLeft = room;
  }, CODE_ROOM_PX);
  const code = page.locator("#wide-code");
  await code.hover();
  let changing = true;
  const changed = changeWhileToldLate(page, change, null).finally(() => (changing = false));
  while (changing) await page.mouse.wheel(SWIPE.x, SWIPE.y);
  const { tellings, above, follows } = await changed;
  const swiped = CODE_ROOM_PX - (await code.evaluate((element) => element.scrollLeft));
  return { tellings, above, follows, swiped };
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
    [
      `a swipe along wide code keeps the live end under ${what} while the page tells old places, in ${theme}`,
      async (page) => {
        await open(page);
        const { tellings, above, follows, swiped } = await changeWhileSwiped(page, change);
        assert.ok(tellings > 0, `${theme}: no old place was told`);
        assert.ok(swiped > 0, `${theme}: the swipe did not move the code`);
        assert.ok(
          follows && above <= END_PX,
          `${theme}: the view stands ${above} px above its end after a swipe of ${swiped} px`,
        );
      },
    ],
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
