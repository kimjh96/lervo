// The layout check's long conversation at its live end, where the agent's replies arrive and stream
// (ADE motion, "Following the stream"; pli_c053a5bb).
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
//
// A pace's step commits within its frame, and when new text was waiting, that commit also ends the
// step's frames, whose effect then paces the new text. A step that asked for its next frame after
// its own commit had ended them kept pacing the text it started with, set the reply back to that
// text's end each frame, and the reply shrank by up to 300 characters at the live end
// (pli_c71799a3); the check reads every row whose text became a shorter start of what it showed.
//
// Both read a reply's own text, without its turn's line: the core answers that line's summary
// whenever it can, outside any frame, into a line whose height was settled when its row mounted
// (pli_4bf6ab12), so its facts joining it are no step of a reply's pace.
/* global document, Element, MutationObserver, NodeFilter -- handed to the page */
import assert from "node:assert/strict";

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
        // The list counts its rows from the end and lays them out in its flow, the newest last.
        const shown = [...rows.querySelectorAll(":scope > [data-index]")];
        for (let at = 1; at < shown.length; at += 1) {
          const before = shown[at - 1];
          const row = shown[at];
          if (Number(row.dataset.index) !== Number(before.dataset.index) - 1) continue;
          const apart = row.getBoundingClientRect().top - before.getBoundingClientRect().bottom;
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
 * one, and each change that shortens a row's text to a start of what it showed. Every frame callback the page asks for from now on takes, as it returns, the changes it
 * made, so only the changes made elsewhere reach the observer. A reply that first shows in a row
 * replaces the row's text rather than lengthening it, in the task that brought it, as it should.
 */
const paceSteps = (page) =>
  page.evaluate(async (watch) => {
    const rows = document.querySelector('[role="log"] [data-index]').parentElement;
    const texts = new Map();
    const found = { framed: 0, outside: [], shrank: [] };
    // A row's reply text, every text in it outside its turn's line.
    const replyText = (row) => {
      const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
      let text = "";
      for (let node = walk.nextNode(); node !== null; node = walk.nextNode())
        if (node.parentElement?.closest("[data-turn-line]") == null) text += node.data;
      return text;
    };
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
        const now = replyText(row);
        texts.set(row, now);
        if (now.length > before.length && now.startsWith(before)) stepped.push(row.dataset.index);
        else if (now.length < before.length && before.startsWith(now))
          found.shrank.push({ row: row.dataset.index, by: before.length - now.length });
      }
      return stepped;
    };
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
      texts.set(row, replyText(row));
    found.framed = 0;
    found.outside.length = 0;
    found.shrank.length = 0;
    await new Promise((done) => setTimeout(done, watch));
    globalThis.requestAnimationFrame = ask;
    found.outside.push(...steps(changes.takeRecords()));
    changes.disconnect();
    return found;
  }, PACE_WATCH_MS);

/** The checks; each opens the layout page itself. */
export const liveEndChecks = {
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
  "a streaming reply never shows less than it showed": async (page) => {
    await page.evaluate(() => globalThis.__layout.earlier());
    await page.waitForSelector('[role="log"] [data-index]');
    await page.waitForTimeout(800);
    const found = await paceSteps(page);
    assert.ok(found.framed > 0, "no reply's pace stepped in a frame while the replies streamed");
    assert.deepEqual(
      found.shrank.slice(0, 8),
      [],
      `a reply's text shrank to a start of what it showed ${String(found.shrank.length)} times, against ${String(found.framed)} steps in frames`,
    );
  },
};
