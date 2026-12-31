// The layout check's unsure messages (ADE design patterns, "Notifications and notices"): a message
// nobody can tell the agent got folds past two lines with a caret to open it, keeps that caret while
// it is open, and folds again; a message left open, or one that fits, shows none. Where the core gave
// only the beginning, opening reads the whole, and one space takes the line from height to height
// whenever the words come. Until 2026-12-31 the two texts moved spaces of their own inside it, so
// the line showed its end height for a frame and started again (Orin, pli_0d4ff971).
/* global document, getComputedStyle, MutationObserver, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

/** A message the person wrote, long enough to run past two folded lines at 320 px. */
const LONG = "Move the release notes into the changelog and keep every heading. ".repeat(4);

/** The unsure message's caret, whether it is open, and the height its text takes. */
const unsureState = (page) =>
  page.evaluate(() => {
    const caret = document.querySelector("button[aria-expanded]");
    const text = document.querySelector("p[data-folded], p:last-of-type");
    return {
      caret: caret?.getAttribute("aria-expanded") ?? null,
      height: text === null ? 0 : text.getBoundingClientRect().height,
    };
  });

/** When the whole message comes, or reading it fails. */
const READS = [
  { when: "before the press", whole: true },
  { when: "at once", whole: true },
  { when: "just after the press", whole: true },
  { when: "long after the press", whole: true },
  { when: "just after the press", whole: false },
  { when: "long after the press", whole: false },
];
/** How far a height may stand from another that it goes on from: rounding to whole pixels. */
const CLOSE_PX = 1;

/**
 * Opens an unsure message whose whole text is read, then closes it. For each change it reads the
 * height before it, the height in the very commit that made it, before a frame shows it, the ends
 * of each motion of a height, and the height the message comes to rest at.
 */
const readWhole = (page, { when, whole }, text, message) =>
  page.evaluate(
    async ({ when, whole, text, message }) => {
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      const rested = () => new Promise((done) => setTimeout(done, 300));
      let answer;
      const reading = new Promise((done, failed) => {
        answer = whole ? () => done(text.repeat(3)) : () => failed(new Error("unread"));
      });
      globalThis.__layout.unsure(`${text}…`, false, { message, read: () => reading });
      await frame();
      const control = document.querySelector("button[aria-expanded]");
      const box = control.parentElement;
      const height = () => Number.parseFloat(getComputedStyle(box).height);
      const moves = () =>
        box
          .getAnimations({ subtree: true })
          .filter(({ effect }) => effect.getKeyframes().some((key) => "height" in key));
      /** Makes a change, and reads the line in the commit that drew it. */
      const change = async (make) => {
        const before = height();
        const drawn = new Promise((done) => {
          const seen = new MutationObserver(() => {
            seen.disconnect();
            const spaces = moves().map(({ effect }) =>
              effect.getKeyframes().map((key) => Number.parseFloat(key.height)),
            );
            done({ before, after: height(), spaces });
          });
          seen.observe(box, { subtree: true, childList: true, attributes: true });
        });
        make();
        return drawn;
      };
      const changes = {};
      if (when === "at once" || when === "before the press") answer();
      // The words are here a while before the person presses.
      if (when === "before the press") await rested();
      changes.press = await change(() => control.click());
      changes.press.expanded = control.getAttribute("aria-expanded");
      if (when === "just after the press") {
        await frame();
        await frame();
      }
      if (when === "long after the press") await rested();
      const here = when === "at once" || when === "before the press";
      if (!here) changes.words = await change(answer);
      await rested();
      changes[here ? "press" : "words"].rests = height();
      changes.close = await change(() => control.click());
      await rested();
      changes.close.rests = height();
      return changes;
    },
    { when, whole, text, message },
  );

/** The checks; each opens the layout page itself. */
export const unsureChecks = {
  "an unsure message the person opens keeps its caret and folds again": async (page) => {
    await page.evaluate((text) => globalThis.__layout.unsure(text, false), LONG);
    await page.waitForTimeout(100);
    const closed = await unsureState(page);
    assert.equal(closed.caret, "false", "a long message folds without a caret to open it");
    await page.click("button[aria-expanded]");
    await page.waitForTimeout(300);
    const opened = await unsureState(page);
    assert.equal(opened.caret, "true", "an opened message lost its caret");
    assert.ok(opened.height > closed.height, `opened, the text is ${opened.height} px high`);
    await page.click("button[aria-expanded]");
    await page.waitForTimeout(300);
    const folded = await unsureState(page);
    assert.equal(folded.caret, "false", "the message does not fold again");
    assert.ok(
      Math.abs(folded.height - closed.height) < 1,
      `folded again, it is ${folded.height} px`,
    );
    await page.evaluate((text) => globalThis.__layout.unsure(text, true), LONG);
    await page.waitForTimeout(100);
    assert.equal((await unsureState(page)).caret, "true", "a message left open shows no caret");
    await page.evaluate(() => globalThis.__layout.unsure("Fix the build.", false));
    await page.waitForTimeout(100);
    assert.equal((await unsureState(page)).caret, null, "a message that fits has a caret");
  },
  "an unsure message read whole moves one space, whenever its words come": async (page) => {
    for (const [index, read] of READS.entries()) {
      const changes = await readWhole(page, read, LONG, `m${String(index)}`);
      assert.equal(changes.press.expanded, "true", `${read.when}: the press got no answer`);
      for (const [name, { before, after, spaces, rests }] of Object.entries(changes)) {
        const at = `${read.whole ? "read" : "unread"} ${read.when}, ${name}`;
        assert.ok(
          Math.abs(after - before) <= CLOSE_PX,
          `${at}: the line went from ${String(before)} to ${String(after)} px in one frame`,
        );
        // A press before the words are here turns the caret, and the height waits for them.
        const waits = name === "press" && "words" in changes;
        assert.equal(spaces.length, waits ? 0 : 1, `${at}: ${String(spaces.length)} spaces move`);
        if (waits) continue;
        assert.ok(
          Math.abs(spaces[0].at(-1) - spaces[0][0] - (rests - before)) <= CLOSE_PX,
          `${at}: the space moves ${JSON.stringify(spaces[0])}, and the line rests at ${String(rests)} px`,
        );
      }
    }
  },
  "an unsure message that could not be read before the press is read again by it": async (page) => {
    const seen = await page.evaluate(async (text) => {
      const rested = () => new Promise((done) => setTimeout(done, 300));
      let reads = 0;
      const read = () => {
        reads += 1;
        return reads === 1 ? Promise.reject(new Error("unread")) : Promise.resolve(text.repeat(3));
      };
      globalThis.__layout.unsure(`${text}…`, false, { message: "again", read });
      await rested();
      const shown = () => ({ reads, buttons: document.querySelectorAll("button").length });
      const closed = shown();
      const failures = [];
      const watched = new MutationObserver(() => failures.push(shown().buttons));
      watched.observe(document.body, { subtree: true, childList: true });
      document.querySelector("button[aria-expanded]").click();
      await rested();
      return {
        closed,
        opened: shown(),
        most: Math.max(...failures),
        text: document.body.innerText,
      };
    }, LONG);
    // One button is the line's own; a second would be the failure's.
    assert.deepEqual(
      seen.closed,
      { reads: 1, buttons: 1 },
      "a closed line says its reading failed",
    );
    assert.deepEqual(seen.opened, { reads: 2, buttons: 1 }, "opening did not read once more");
    assert.equal(seen.most, 1, "opening showed the failure of a reading nobody asked for");
    assert.ok(seen.text.includes(LONG.repeat(3).trim()), "the whole message does not show");
  },
  "an unsure message left open keeps its words as reading comes and goes": async (page) => {
    const seen = await page.evaluate(async (text) => {
      const rested = () => new Promise((done) => setTimeout(done, 300));
      let answer;
      const show = (read) =>
        globalThis.__layout.unsure(`${text}…`, false, { message: "readable-late", read });
      show(undefined);
      await rested();
      const control = document.querySelector("button[aria-expanded]");
      const height = () => control.parentElement.getBoundingClientRect().height;
      control.click();
      await rested();
      const opened = height();
      show(() => new Promise((done) => (answer = () => done(text.repeat(3)))));
      await rested();
      const reading = height();
      answer();
      await rested();
      const whole = height();
      show(undefined);
      await rested();
      return { opened, reading, whole, lost: height() };
    }, LONG);
    assert.ok(
      Math.abs(seen.reading - seen.opened) <= CLOSE_PX,
      `once it could be read, the open line went from ${String(seen.opened)} to ${String(seen.reading)} px`,
    );
    assert.ok(seen.whole > seen.opened, "the whole message does not show");
    assert.ok(
      Math.abs(seen.lost - seen.whole) <= CLOSE_PX,
      `with the connection lost, the read words went from ${String(seen.whole)} to ${String(seen.lost)} px`,
    );
  },
  "an unsure message left open keeps the words it read when reading them again would fail": async (
    page,
  ) => {
    const seen = await page.evaluate(async (text) => {
      const rested = () => new Promise((done) => setTimeout(done, 300));
      let reads = 0;
      const show = (read) =>
        globalThis.__layout.unsure(`${text}…`, false, { message: "read-once", read });
      show(() => Promise.resolve(text.repeat(3)));
      await rested();
      const control = document.querySelector("button[aria-expanded]");
      const height = () => control.parentElement.getBoundingClientRect().height;
      control.click();
      await rested();
      const whole = height();
      // The connection is lost, and the next one answers no reading.
      show(undefined);
      await rested();
      show(() => {
        reads += 1;
        return Promise.reject(new Error("unread"));
      });
      await rested();
      return { whole, after: height(), reads, buttons: document.querySelectorAll("button").length };
    }, LONG);
    assert.ok(
      Math.abs(seen.after - seen.whole) <= CLOSE_PX,
      `connected again, the read words went from ${String(seen.whole)} to ${String(seen.after)} px`,
    );
    assert.equal(seen.buttons, 1, "the line says that reading failed, over words it had read");
    assert.equal(seen.reads, 0, "words already read were read again");
  },
  "an unsure message left open comes back to the list at the height of all its words": async (
    page,
  ) => {
    const seen = await page.evaluate(async (text) => {
      const rested = () => new Promise((done) => setTimeout(done, 300));
      let reads = 0;
      const read = () => {
        reads += 1;
        return Promise.resolve(text.repeat(3));
      };
      // Another `opened` mounts the line anew under the same conversation, as the list does.
      const show = (opened) =>
        globalThis.__layout.unsure(`${text}…`, opened, { message: "comes-back", read });
      const line = () => document.querySelector("button[aria-expanded]").parentElement;
      const height = () => line().getBoundingClientRect().height;
      show(false);
      await rested();
      line().querySelector("button[aria-expanded]").click();
      await rested();
      const whole = height();
      show(true);
      const back = height();
      const moves = line()
        .getAnimations({ subtree: true })
        .filter(({ effect }) => effect.getKeyframes().some((key) => "height" in key)).length;
      await rested();
      return { whole, back, moves, rests: height(), reads };
    }, LONG);
    for (const [name, height] of [
      ["as it came back", seen.back],
      ["at rest", seen.rests],
    ])
      assert.ok(
        Math.abs(height - seen.whole) <= CLOSE_PX,
        `${name}, the open line stood at ${String(height)} px, not ${String(seen.whole)}`,
      );
    assert.equal(seen.moves, 0, "the line that came back opened its space again");
    assert.equal(seen.reads, 1, `the message was read ${String(seen.reads)} times`);
  },
  "an unsure message shows its words whichever of its readings brings them": async (page) => {
    const seen = await page.evaluate(async (text) => {
      const rested = (ms = 300) => new Promise((done) => setTimeout(done, ms));
      const control = () => document.querySelector("button[aria-expanded]");
      const height = () => control().parentElement.getBoundingClientRect().height;
      const refuses = () => Promise.reject(new Error("unread"));
      const heights = {};
      // Each opens the line while a first reading runs; `change` is what comes before that one ends.
      for (const [name, change] of [
        ["nothing else", () => undefined],
        ["a failed reading of the line that came back", (show) => show(refuses, true)],
        ["a failed reading over the next connection", (show) => show(refuses)],
        [
          "a time without any reading",
          async (show) => {
            show(undefined);
            await rested();
            show(() => new Promise(() => undefined));
          },
        ],
      ]) {
        let answer;
        const first = new Promise((done) => (answer = () => done(text.repeat(3))));
        const show = (read, opened = false) =>
          globalThis.__layout.unsure(`${text}…`, opened, { message: `late: ${name}`, read });
        show(() => first);
        await rested();
        control().click();
        await rested();
        await change(show);
        await rested();
        answer();
        await rested();
        heights[name] = { height: height(), buttons: document.querySelectorAll("button").length };
      }
      return heights;
    }, LONG);
    const { "nothing else": plain, ...others } = seen;
    for (const [name, { height, buttons }] of Object.entries(others)) {
      assert.ok(
        Math.abs(height - plain.height) <= CLOSE_PX,
        `${name}: with the words read, the open line stands at ${String(height)} px, not ${String(plain.height)}`,
      );
      assert.equal(buttons, 1, `${name}: the line says that reading failed, over its words`);
    }
  },
  "an unsure message folded while it is read again waits for its words when it opens": async (
    page,
  ) => {
    const seen = await page.evaluate(async (text) => {
      const rested = () => new Promise((done) => setTimeout(done, 300));
      let reads = 0;
      let answer;
      // Two readings fail, the second under the open line; the third is the one the person asks for.
      const read = () => {
        reads += 1;
        return reads < 3
          ? Promise.reject(new Error("unread"))
          : new Promise((done) => (answer = () => done(text.repeat(3))));
      };
      globalThis.__layout.unsure(`${text}…`, false, { message: "folded-again", read });
      await rested();
      const control = document.querySelector("button[aria-expanded]");
      const height = () => control.parentElement.getBoundingClientRect().height;
      const heights = { closed: height() };
      control.click();
      await rested();
      [...document.querySelectorAll("button")].find((button) => button !== control).click();
      await rested();
      heights.again = height();
      control.click();
      await rested();
      control.click();
      await rested();
      heights.reopened = height();
      const caret = control.getAttribute("aria-expanded");
      answer();
      await rested();
      return { ...heights, caret, whole: height(), reads };
    }, LONG);
    const { closed, again, reopened, whole } = seen;
    assert.equal(seen.reads, 3, `the message was read ${String(seen.reads)} times`);
    assert.ok(again > closed, "reading again folded the text the person had open");
    assert.equal(seen.caret, "true", "the press got no answer");
    assert.ok(
      Math.abs(reopened - closed) <= CLOSE_PX,
      `opened before its words, the line went from ${String(closed)} to ${String(reopened)} px`,
    );
    assert.ok(whole > again, "the whole message does not show");
  },
};
