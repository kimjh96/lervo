// The layout check's long conversation, read back through its earlier pages and down again through
// the later pages the window's bound dropped (ADE motion, "Following the stream"; pli_8ba71878,
// pli_293eb314). A reader who scrolls sees each row move by exactly what they scrolled, while pages
// land and rows mount and are measured: a row that moves by anything else is the view jumping
// under the reader. Each step turns the wheel once, moves the list by one wheel step as the wheel
// does, and reads in the painted frame where the row the reader holds stands, up until the reader
// reaches the conversation's start and no page is left to land, then down until the live end.
//
// The step moves the list itself rather than through the browser's wheel: how far one wheel turn
// scrolls, and in which frame, is the platform's (Linux WebKit scrolls it smoothly over several
// frames, macOS WebKit can apply it a frame late), so a step through `page.mouse.wheel` reads the
// platform, not the view. The wheel event still goes first, as a real wheel's does, so the view
// reads the reader's own scroll.
//
// While the reader scrolls, the list writes no scroll position of its own (pli_40fa7ee0): on macOS
// the scrolling thread owns the position during a wheel or trackpad scroll, so a write from the
// page lands a frame late or over the reader's next step, which the reader sees as stutter. The
// browser keeps the reader's place itself; each step counts the writes that are not the reader's.
// An agent works at the live end all the while, so what changes below the reader waits for the
// scroll to rest and then lands without moving the row the reader holds; so does a later page, which
// lands below the reader once they rest at the end of what the list shows. Last, the reader reads a
// little above the live end in short bursts, resting between them, while the agent's reply streams
// below: each rest lets the reply's text land and start to flow in at its pace, and the reader's
// next burst must hold that pace too, or the reply grows below them and the list writes over their
// scroll (pli_293eb314).
//
// A reply that arrives at the live end also changes the row before it, which gives up the end and
// takes back its room below it. The list must know that height in the commit that changed it: the
// row's resize observer reports it only at the next frame, after any input that frame handles
// first, so a reader's wheel in that frame met the scroll write that keeps their place
// (pli_c053a5bb). Each arrival's commit is read in the same task, before any frame, where every row
// must begin where the row before it ends.
//
// A streaming reply's text grows only in the frame that paces it, before that frame's layout. A step
// left as an ordinary update rendered in a later task, or inside the next synchronous render: when
// rows mounted above the reader, the list's resize observer rendered at once, which takes every
// pending ordinary update along, so the reply grew during the observer's delivery and its new
// height went unmeasured for a frame (pli_c053a5bb). That showed only on a loaded runner; the
// check reads its cause instead, every step of a reply's pace outside a frame callback.
/* global document, Element, getComputedStyle, MutationObserver, requestAnimationFrame, WheelEvent -- handed to the page */
import assert from "node:assert/strict";

/** How far one wheel step scrolls, a quick wheel. */
const STEP_PX = 60;
/** How far a row may stray in a step and still read as standing still: subpixel rounding. */
const STILL_PX = 1;
/** The most steps each way; enough to scroll through the scene's eight pages at `STEP_PX`. */
const STEPS = 2400;
/** Steps at the start that wait for a page still on its way before the reader stops. */
const WAITS = 10;
/** How long the reader rests before the row they hold is read again: past the scroll's rest. */
const REST_READ_MS = 600;
/** How many wheel steps above the live end the reader reads while the agent's reply streams. */
const NEAR_STEPS = 5;
/** Bursts of wheel steps near the live end; each ends where it started, under `NEAR_STEPS`. */
const BURSTS = 12;
/**
 * One burst's wheel steps: up and back down, never as far as the live end, and long enough that
 * the reply grows by more than a line while the list holds it.
 */
const BURST = [STEP_PX, STEP_PX, STEP_PX, -STEP_PX, -STEP_PX, -STEP_PX];
/** How many frames each step of a burst takes, so the burst holds the list for its own while. */
const BURST_FRAMES = 4;
/**
 * How long the reader rests between bursts: just past the scroll's rest (150 ms), so what the list
 * held lands and the reply's new text has only begun to flow in when the next burst starts.
 */
const BURST_REST_MS = 170;

/**
 * How far the row the reader holds moves while they rest, as what waited lands, with the row's
 * index and the view's distance from the start on both sides of the rest, so a failure names
 * where the row went.
 */
const rested = (page, wait) =>
  page.evaluate(async (ms) => {
    const row = globalThis.__held;
    const log = document.querySelector('[role="log"]');
    const read = () => ({
      connected: row?.isConnected === true,
      index: row?.dataset.index ?? null,
      top: row?.isConnected === true ? row.getBoundingClientRect().top : null,
      rows: log.querySelectorAll("[data-index]").length,
      scrollTop: log.scrollTop,
      scrollHeight: log.scrollHeight,
    });
    const before = read();
    await new Promise((done) => setTimeout(done, ms));
    await new Promise((done) => requestAnimationFrame(done));
    const after = read();
    const moved = before.top !== null && after.top !== null ? after.top - before.top : null;
    return { moved, before, after };
  }, wait);

/**
 * One step: holds the row given by `globalThis.__held`, or the row nearest the view's middle when
 * that one left the view, turns the wheel by `step` (up when positive), and reads in the painted
 * frame how far the held row moved, how far the reader scrolled, whether the list follows the live
 * end, and whether it shows the conversation's end.
 */
const turn = (page, step) =>
  page.evaluate(async (by) => {
    const log = document.querySelector('[role="log"]');
    let scroller = log;
    while (scroller !== null && !/auto|scroll/.test(getComputedStyle(scroller).overflowY))
      scroller = scroller.parentElement;
    // A list that lays out from its end scrolls to positions below zero, its end's position.
    const fromStart = () =>
      scroller.scrollTop +
      (getComputedStyle(scroller).flexDirection === "column-reverse"
        ? scroller.scrollHeight - scroller.clientHeight
        : 0);
    const fromEnd = () => scroller.scrollHeight - scroller.clientHeight - fromStart();
    if (globalThis.__writes === undefined) {
      globalThis.__writes = 0;
      const count = () => {
        if (globalThis.__reader !== true) globalThis.__writes += 1;
      };
      const top = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
      Object.defineProperty(scroller, "scrollTop", {
        configurable: true,
        get() {
          return top.get.call(this);
        },
        set(value) {
          count();
          top.set.call(this, value);
        },
      });
      for (const name of ["scroll", "scrollBy", "scrollTo"]) {
        const write = scroller[name];
        scroller[name] = function (...args) {
          count();
          return write.apply(this, args);
        };
      }
    }
    const written = globalThis.__writes;
    const view = scroller.getBoundingClientRect();
    const inView = (row) => {
      if (row?.isConnected !== true) return false;
      const top = row.getBoundingClientRect().top;
      return top >= view.top && top <= view.bottom - 40;
    };
    let row = globalThis.__held;
    if (!inView(row)) {
      const middle = (view.top + view.bottom) / 2;
      row = null;
      for (const candidate of log.querySelectorAll("[data-index]")) {
        const box = candidate.getBoundingClientRect();
        if (box.bottom < view.top || box.top > view.bottom) continue;
        if (
          row === null ||
          Math.abs(box.top - middle) < Math.abs(row.getBoundingClientRect().top - middle)
        )
          row = candidate;
      }
      globalThis.__held = row;
    }
    const before = row?.getBoundingClientRect().top ?? null;
    const from = scroller.scrollTop;
    const left = by > 0 ? fromStart() : fromEnd();
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -by, bubbles: true }));
    globalThis.__reader = true;
    scroller.scrollTop = from - by;
    globalThis.__reader = false;
    // The agent's reply grows in the same moment, before the browser sends the scroll's event: a
    // view that learns of the reader's scroll only from that event follows the reply and pulls the
    // reader back to the live end (pli_293eb314).
    globalThis.__layout.earlierDelta();
    await new Promise((done) => requestAnimationFrame(done));
    // A frame's animations advance before its frame callbacks, and a row measured anew is kept in
    // place only after layout, before the paint: the read waits for the painted frame, or it saw
    // a space that grew in that frame before the view kept the reader's row.
    await new Promise((done) => setTimeout(done));
    const kept = before !== null && inView(row);
    return {
      kept,
      moved: kept ? row.getBoundingClientRect().top - before : null,
      // What the reader scrolled: one step, or what was left before them.
      scrolled: Math.sign(by) * Math.min(Math.abs(by), left),
      fromStart: fromStart(),
      fromEnd: fromEnd(),
      live: scroller.dataset.live === "true",
      ended: log.querySelector("[data-last]") !== null,
      writes: globalThis.__writes - written,
    };
  }, step);

/** Notes a step whose held row moved but by the scroll, and a step the list wrote in. */
const note = (step, after, { strays, writes }) => {
  if (after.kept && Math.abs(after.moved - after.scrolled) >= STILL_PX)
    strays.push({ step, moved: Math.round(after.moved * 10) / 10, scrolled: after.scrolled });
  if (after.writes > 0) writes.push({ step, writes: after.writes });
};

/** Turns the wheel up step by step to the conversation's start. */
const scrollUp = async (page) => {
  const found = { strays: [], writes: [] };
  let steps = 0;
  let waited = 0;
  let fromStart = null;
  for (; steps < STEPS && waited < WAITS; steps += 1) {
    const after = await turn(page, STEP_PX);
    note(steps, after, found);
    waited = after.fromStart === 0 ? waited + 1 : 0;
    fromStart = after.fromStart;
  }
  return { ...found, steps, fromStart };
};

/**
 * Turns the wheel down step by step to the live end. At the end of what the list shows, the reader
 * rests, the later page lands below them, and the row they hold must stay where it stands. The step
 * that reaches the live end follows the agent's reply from there, as the list does at the live end.
 */
const scrollDown = async (page) => {
  const found = { strays: [], writes: [] };
  const landings = [];
  let steps = 0;
  let ended = false;
  for (; steps < STEPS && !ended; steps += 1) {
    const after = await turn(page, -STEP_PX);
    // A later page that landed while the reader rested within reach of it can reach the live end,
    // so the step that reaches the end is the live one.
    if (after.live) {
      ended = after.ended;
      break;
    }
    note(steps, after, found);
    if (after.fromEnd > 0) continue;
    ended = after.ended;
    if (!ended) landings.push({ step: steps, ...(await rested(page, REST_READ_MS)) });
  }
  return { ...found, landings, steps, ended };
};

/** Waits `count` painted frames in the page. */
const frames = (page, count) =>
  page.evaluate(async (left) => {
    for (let frame = 0; frame < left; frame += 1)
      await new Promise((done) => requestAnimationFrame(done));
  }, count);

/**
 * Reads a little above the live end in bursts while the agent's reply streams below the reader,
 * resting between them, and notes each step whose held row strayed or that the list wrote in. The
 * reader first rests at the live end, where what waited out their scroll down lands and the list
 * follows the reply, which moves the rows by the reply's growth, not by their scroll.
 */
const nearTheEnd = async (page) => {
  const found = { strays: [], writes: [] };
  await page.waitForTimeout(REST_READ_MS);
  let steps = 0;
  for (; steps < NEAR_STEPS; steps += 1) note(steps, await turn(page, STEP_PX), found);
  for (let burst = 0; burst < BURSTS; burst += 1) {
    await page.waitForTimeout(BURST_REST_MS);
    for (const by of BURST) {
      note(steps, await turn(page, by), found);
      steps += 1;
      await frames(page, BURST_FRAMES);
    }
  }
  return { ...found, steps };
};

/** How long the arrivals at the live end are watched: the agent's next reply comes each second. */
const ARRIVALS_MS = 4000;
/** How far apart two rows may stand and still count as touching, the fraction a layout rounds. */
const TOUCH_PX = 0.5;

/**
 * Watches the replies that arrive at the live end, and reads each commit in which a row gives up the
 * conversation's end in the task of that commit: how many rows gave it up, and each pair of rows
 * that did not touch then, as the gap the later row stood from the earlier one's end.
 */
const arrivals = (page) =>
  page.evaluate(
    async ({ watch, touch }) => {
      const rows = document.querySelector('[role="log"] [data-index]').parentElement;
      const found = { gaveUp: 0, apart: [] };
      const startOf = (row) => Number(/translateY\((-?[\d.]+)px\)/.exec(row.style.transform)?.[1]);
      // Both observers report one commit in the same checkpoint, so its rows are read once.
      let reading = false;
      const read = (records) => {
        found.gaveUp += records.filter(
          (record) => record.type === "attributes" && !record.target.hasAttribute("data-last"),
        ).length;
        if (reading) return;
        reading = true;
        queueMicrotask(() => {
          reading = false;
        });
        const shown = [...rows.querySelectorAll(":scope > [data-index]")].sort(
          (one, other) => Number(one.dataset.index) - Number(other.dataset.index),
        );
        for (let at = 1; at < shown.length; at += 1) {
          const before = shown[at - 1];
          const row = shown[at];
          if (Number(row.dataset.index) !== Number(before.dataset.index) + 1) continue;
          const apart = startOf(row) - startOf(before) - before.getBoundingClientRect().height;
          if (Math.abs(apart) >= touch)
            found.apart.push({
              row: Number(row.dataset.index),
              apart: Math.round(apart * 10) / 10,
            });
        }
      };
      // A row's own content grows in its own commits, which the list learns from its resize
      // observer, so only the list's commits are read: rows that mount and the end that moves.
      const mounts = new MutationObserver(read);
      const ends = new MutationObserver(read);
      mounts.observe(rows, { childList: true });
      ends.observe(rows, { subtree: true, attributes: true, attributeFilter: ["data-last"] });
      await new Promise((done) => setTimeout(done, watch));
      read([...mounts.takeRecords(), ...ends.takeRecords()]);
      mounts.disconnect();
      ends.disconnect();
      return found;
    },
    { watch: ARRIVALS_MS, touch: TOUCH_PX },
  );

/** How long the streaming replies are watched: several replies, each over many frames. */
const PACE_WATCH_MS = 3000;

/**
 * Watches the replies that stream at the live end and counts the steps of their pace, each change
 * that lengthens a row's text and keeps what it showed, made inside a frame callback and outside
 * one. Every frame callback the page asks for from now on takes, as it returns, the changes it
 * made, so only the changes made elsewhere reach the observer. A reply that first shows in a row
 * replaces the row's text rather than lengthening it, in the task that brought it, as it should.
 */
const paceSteps = (page) =>
  page.evaluate(async (watch) => {
    const rows = document.querySelector('[role="log"] [data-index]').parentElement;
    const texts = new Map();
    // The rows whose text lengthened, keeping what it showed, since they were last read.
    const steps = (records) => {
      const changed = new Set();
      for (const record of records) {
        const at = record.target instanceof Element ? record.target : record.target.parentElement;
        const row = at === rows ? null : at?.closest("[data-index]");
        if (row) changed.add(row);
      }
      const stepped = [];
      for (const row of changed) {
        const before = texts.get(row) ?? "";
        const now = row.textContent;
        texts.set(row, now);
        if (now.length > before.length && now.startsWith(before)) stepped.push(row.dataset.index);
      }
      return stepped;
    };
    const found = { framed: 0, outside: [] };
    const changes = new MutationObserver((records) => found.outside.push(...steps(records)));
    changes.observe(rows, { subtree: true, childList: true, characterData: true });
    const ask = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (callback) =>
      ask.call(globalThis, (now) => {
        try {
          callback(now);
        } finally {
          found.framed += steps(changes.takeRecords()).length;
        }
      });
    // A frame asked for before this one still runs as it was asked, so the count starts after it.
    for (let wait = 0; wait < 3; wait += 1)
      await new Promise((done) => globalThis.requestAnimationFrame(done));
    changes.takeRecords();
    for (const row of rows.querySelectorAll(":scope > [data-index]"))
      texts.set(row, row.textContent);
    found.framed = 0;
    found.outside.length = 0;
    await new Promise((done) => setTimeout(done, watch));
    globalThis.requestAnimationFrame = ask;
    found.outside.push(...steps(changes.takeRecords()));
    changes.disconnect();
    return found;
  }, PACE_WATCH_MS);

/** The checks; each opens the layout page itself. */
export const earlierChecks = {
  "a reader scrolling up through earlier pages and down through later ones sees rows move only by the scroll":
    async (page) => {
      await page.evaluate(() => globalThis.__layout.earlier());
      await page.waitForSelector('[role="log"] [data-index]');
      await page.waitForTimeout(800);
      const result = await scrollUp(page);
      const { strays } = result;
      assert.equal(
        result.fromStart,
        0,
        `the reader did not reach the start: ${JSON.stringify({ ...result, strays: strays.slice(0, 12) })}`,
      );
      assert.deepEqual(
        strays.slice(0, 12),
        [],
        `the held row strayed from the scroll in ${String(strays.length)} of ${String(result.steps)} steps`,
      );
      assert.deepEqual(
        result.writes.slice(0, 12),
        [],
        `the list wrote its own scroll position in ${String(result.writes.length)} of ${String(result.steps)} steps`,
      );
      const rest = await rested(page, REST_READ_MS);
      assert.ok(
        rest.moved !== null && Math.abs(rest.moved) < STILL_PX,
        `the held row moved ${String(rest.moved)} px while the reader rested: ${JSON.stringify(rest)}`,
      );
      const down = await scrollDown(page);
      const strayed = down.landings.filter(
        (landing) => landing.moved === null || Math.abs(landing.moved) >= STILL_PX,
      );
      assert.ok(
        down.ended && down.landings.length > 0,
        `the reader did not read down through a later page to the end: ${JSON.stringify({ ...down, landings: down.landings.slice(0, 4) })}`,
      );
      assert.deepEqual(
        down.strays.slice(0, 12),
        [],
        `scrolling down, the held row strayed from the scroll in ${String(down.strays.length)} of ${String(down.steps)} steps`,
      );
      assert.deepEqual(
        down.writes.slice(0, 12),
        [],
        `scrolling down, the list wrote its own scroll position in ${String(down.writes.length)} of ${String(down.steps)} steps`,
      );
      assert.deepEqual(
        strayed.slice(0, 4),
        [],
        `the held row moved in ${String(strayed.length)} of ${String(down.landings.length)} later pages landing below the reader`,
      );
      const near = await nearTheEnd(page);
      assert.deepEqual(
        { strays: near.strays.slice(0, 12), writes: near.writes.slice(0, 12) },
        { strays: [], writes: [] },
        `above the streaming reply, the held row strayed from the scroll in ${String(near.strays.length)} and the list wrote its own scroll position in ${String(near.writes.length)} of ${String(near.steps)} steps`,
      );
    },
  "a reply that arrives at the live end leaves the row before it laid out in the same commit":
    async (page) => {
      await page.evaluate(() => globalThis.__layout.earlier());
      await page.waitForSelector('[role="log"] [data-index]');
      await page.waitForTimeout(800);
      const found = await arrivals(page);
      assert.ok(
        found.gaveUp >= 2,
        `no reply arrived to take the end: ${String(found.gaveUp)} rows gave it up`,
      );
      assert.deepEqual(
        found.apart.slice(0, 8),
        [],
        `${String(found.apart.length)} rows stood apart from the row before them in the commit that moved the end, over ${String(found.gaveUp)} arrivals`,
      );
    },
  "a streaming reply grows only in the frame that paces it": async (page) => {
    await page.evaluate(() => globalThis.__layout.earlier());
    await page.waitForSelector('[role="log"] [data-index]');
    await page.waitForTimeout(800);
    const found = await paceSteps(page);
    assert.deepEqual(
      found.outside.slice(0, 8),
      [],
      `a reply's pace stepped outside a frame ${String(found.outside.length)} times, against ${String(found.framed)} steps in frames`,
    );
    assert.ok(found.framed > 0, "no reply's pace stepped in a frame while the replies streamed");
  },
};
