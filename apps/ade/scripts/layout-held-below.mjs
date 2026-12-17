// The scroll check's reply that streams in place while the reader reads back (ADE motion,
// "Following the stream"; pli_627f6466). The list lays out from its end, so a row that grows moves
// only the rows above it, and while the reader is away from the end a reply grows only while its
// bottom stands above the middle of the view, where they read (`holdsRow`). The list judges that
// from the virtualizer's offset when it renders; this scene judges it from the view's own scroll,
// read in every painted frame, while the reader carries a streaming reply across the middle and
// back, and says where the two disagree.
/* global document, getComputedStyle, requestAnimationFrame, WheelEvent -- handed to the page */
import assert from "node:assert/strict";

/** How far one step scrolls: short, so a frame that grows near the middle shows on its own. */
const STEP_PX = 4;
/** How far above, then below, the middle the reply's bottom travels in each pass. */
const TRAVEL_PX = 96;
/** How far a row may move in a frame, or a bottom stand off the middle, as subpixel rounding. */
const STILL_PX = 1;
/** The least the reply must grow above the middle, so the scene read a reply that streams. */
const LEAST_GROWTH_PX = 40;

/**
 * Scrolls up by more than a view, streams a line into the reply nearest above the middle each
 * step, and scrolls in `STEP_PX` steps until its bottom stands `TRAVEL_PX` below the middle, then
 * back until it stands as far above. Each painted frame records where the reply's bottom stood from
 * the middle by the view's live scroll (`below`, positive under it), how far it grew, and how far
 * the row the reader read moved but by their scroll (`stray`).
 */
const carryAcross = (page) =>
  page.evaluate(
    async ({ step, travel }) => {
      const log = document.querySelector('[role="log"]');
      let scroller = log;
      while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
        scroller = scroller.parentElement;
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      // The reader leaves the end in wheel steps, each move after its wheel event as a real wheel's
      // (see `layout-following.mjs`), and the list holds what it shows for them from then on.
      // Toward the start is toward a smaller scroll, whether the list lays out from its end or not.
      const far = Math.min(scroller.scrollHeight - scroller.clientHeight, scroller.clientHeight);
      for (let moved = 0; moved < far; moved += 60) {
        scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -60, bubbles: true }));
        scroller.scrollTop -= 60;
        await frame();
        await frame();
      }
      for (let wait = 0; wait < 20; wait += 1) await frame();
      const view = scroller.getBoundingClientRect();
      const middle = (view.top + view.bottom) / 2;
      const rows = () => [...log.querySelectorAll("[data-index]")];
      const reply = rows().findLast((row) => {
        const box = row.getBoundingClientRect();
        return (
          box.top > view.top && box.bottom <= middle - travel && /Step \d+:/.test(row.textContent)
        );
      });
      if (reply === undefined) return { found: false };
      const itemId = `a${String(Number(/Step (\d+):/.exec(reply.textContent)[1]) - 1)}`;
      // The row the reader reads: the one whose top stands nearest the middle, the reply aside.
      const reading = () => {
        let read = null;
        for (const row of rows()) {
          if (row === reply) continue;
          const top = row.getBoundingClientRect().top;
          if (top < view.top || top > view.bottom) continue;
          if (
            read === null ||
            Math.abs(top - middle) < Math.abs(read.getBoundingClientRect().top - middle)
          )
            read = row;
        }
        return read;
      };
      const pass = async (direction, done) => {
        const frames = [];
        while (!done(reply.getBoundingClientRect().bottom - middle) && frames.length < 400) {
          const read = reading();
          const readTop = read?.getBoundingClientRect().top ?? null;
          const height = reply.getBoundingClientRect().height;
          const from = scroller.scrollTop;
          scroller.dispatchEvent(
            new WheelEvent("wheel", { deltaY: -direction * step, bubbles: true }),
          );
          scroller.scrollTop = from - direction * step;
          // How far the rows moved down with the reader's scroll: up by the step, or as far as the
          // browser let them.
          const scrolled = from - scroller.scrollTop;
          // The agent's reply streams on in the same moment, before the browser sends the scroll's
          // event: a judgment that learns of the scroll only from that event reads the view where
          // it stood before the step.
          globalThis.__layout.followingStream(itemId);
          await frame();
          // The read waits for the painted frame, after layout placed the rows (see `press`).
          await new Promise((settled) => setTimeout(settled));
          const box = reply.getBoundingClientRect();
          frames.push({
            below: box.bottom - middle,
            grew: box.height - height,
            stray:
              read?.isConnected === true && readTop !== null
                ? read.getBoundingClientRect().top - readTop - scrolled
                : null,
          });
        }
        return frames;
      };
      // Up first: the reply's bottom moves down across the middle, where it must stop growing.
      const across = await pass(1, (below) => below >= travel);
      // Then down: it rises back across the middle, where it may grow again.
      const back = await pass(-1, (below) => below <= -travel);
      return { found: true, itemId, across, back };
    },
    { step: STEP_PX, travel: TRAVEL_PX },
  );

const round = (value) => Math.round(value * 10) / 10;

/** The frames of `frames` whose reply's bottom stood within two steps of the middle. */
const nearMiddle = (frames) =>
  frames
    .filter(({ below }) => Math.abs(below) <= 2 * STEP_PX)
    .map(({ below, grew }) => `${round(below)} grew ${round(grew)}`)
    .join(", ");

/** The checks; each opens the layout page itself. */
export const heldBelowChecks = {
  // A reply that streams below the reader moves every row they read, so it waits while its bottom
  // stands under the middle, and grows while it stands above (`holdsRow`). The list judges that
  // from the virtualizer's offset when it renders; read from the view's own scroll in every painted
  // frame, no frame grows the reply under the middle, and no row the reader reads moves but by
  // their scroll (Bora's follow-up on #1701, pli_627f6466).
  "a reply that streams in place grows only above the reader's middle, by the view's own scroll":
    async (page) => {
      await page.evaluate(() => globalThis.__layout.following());
      await page.waitForSelector('[role="log"] [aria-expanded]');
      await page.waitForTimeout(800);
      const scene = await carryAcross(page);
      assert.ok(scene.found, "no reply stands far enough above the view's middle");
      const frames = [...scene.across, ...scene.back];
      const under = frames.filter(({ below, grew }) => below >= STILL_PX && grew > STILL_PX / 2);
      const above = frames.filter(({ below, grew }) => below < 0 && grew > STILL_PX / 2);
      const grewAbove = above.reduce((sum, { grew }) => sum + grew, 0);
      const strays = frames.filter(({ stray }) => stray !== null && Math.abs(stray) >= STILL_PX);
      const heldUnder = frames.filter(({ below }) => below >= STILL_PX).length;
      // Where the reply first grew after its bottom rose back above the middle.
      const rose = scene.back.findIndex(({ below }) => below < 0);
      const released = rose === -1 ? -1 : scene.back.slice(rose).findIndex(({ grew }) => grew > 0);
      // What the scene read, printed whether it passes or not: how often the reply grew on each
      // side of the middle, and each frame near the middle with its growth.
      const again = released === -1 ? "never" : `${String(released)} frames after`;
      const read = [
        `${scene.itemId}: ${String(frames.length)} frames`,
        `grew in ${String(above.length)} above the middle (${String(round(grewAbove))} px)`,
        `grew in ${String(under.length)} of ${String(heldUnder)} under it`,
        `${String(strays.length)} strays`,
        `grew again ${again} it rose above`,
      ].join("; ");
      for (const line of [
        read,
        `across: ${nearMiddle(scene.across)}`,
        `back: ${nearMiddle(scene.back)}`,
      ])
        process.stdout.write(`        ${line}\n`);
      assert.ok(
        scene.across.at(-1).below >= 0 && scene.back.at(-1).below < 0,
        `the reply did not cross the middle and back: ended ${round(scene.across.at(-1).below)} then ${round(scene.back.at(-1).below)} px from it`,
      );
      assert.ok(
        grewAbove > LEAST_GROWTH_PX,
        `the reply grew only ${round(grewAbove)} px above the middle, so the scene read no stream`,
      );
      assert.deepEqual(
        under.map(({ below, grew }) => ({ below: round(below), grew: round(grew) })),
        [],
        "the reply grew under the reader's middle, judged by the view's own scroll",
      );
      assert.deepEqual(
        strays.map(({ below, stray }) => ({ below: round(below), stray: round(stray) })),
        [],
        "the row the reader read moved but by their scroll",
      );
    },
};
