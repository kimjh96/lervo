// The layout check's tool lines (ADE design patterns, "One tool-line shape"). A finished tool line
// is one line however long its words are: words that fit read whole, and words that run past the
// row end in an ellipsis at its edge. On ade-v0.26.0 a Lervo help line, "Looked up the help for
// work", broke before its command with the row's width free (pli_367d35e4), since the class of
// the place its words change in was also the sentence's, and the place's rule laid the sentence's
// command out as a block. Fonts differ between machines, so no check names a width in pixels; a
// line is one line while it is less than one and a half times as high as a short Read line, since a
// line's mono part, or its lack, moves its height by a fraction of a pixel.
// It also changes a command's output while its line opens, to hold the rule for whatever a place
// shows: the app's own tool lines come finished and never change. The opening goes on to the new
// height. Until 2026-12-31 it went to the height it began for, and what the output had grown by showed
// in the frame the opening ended, about 150 px (Orin, pli_4cf30a18).
/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

import { holdOpenings } from "./held-openings.mjs";

/** Lines whose words fit a 480 px conversation, and lines whose words do not. */
const FITS = ["read", "help", "help-command"];
const RUNS_PAST = ["search-long", "grep-long"];

/**
 * Each line's row height and edges, and its words cut by an ellipsis: an element that clips its
 * own text with `text-overflow: ellipsis`, with only inline content, so the ellipsis is drawn.
 */
const readLines = (page) =>
  page.evaluate(() => {
    const lines = {};
    for (const box of document.querySelectorAll("[data-line]")) {
      const row = box.firstElementChild.firstElementChild;
      const edge = row.getBoundingClientRect();
      const cut = [];
      let past = 0;
      for (const element of row.querySelectorAll("*")) {
        // What an element shows ends where the parts that clip it end.
        let right = element.getBoundingClientRect().right;
        for (let parent = element.parentElement; parent !== row; parent = parent.parentElement)
          if (getComputedStyle(parent).overflow !== "visible")
            right = Math.min(right, parent.getBoundingClientRect().right);
        if (element.getBoundingClientRect().width > 0) past = Math.max(past, right - edge.right);
        const style = getComputedStyle(element);
        if (element.scrollWidth <= element.clientWidth || style.textOverflow !== "ellipsis")
          continue;
        const inline = [...element.children].every((child) =>
          getComputedStyle(child).display.startsWith("inline"),
        );
        cut.push({ words: element.textContent, inline, hidden: style.overflow === "hidden" });
      }
      lines[box.dataset.line] = { height: edge.height, past, cut };
    }
    return lines;
  });

const showTools = async (page, width) => {
  await page.evaluate((shown) => globalThis.__layout.tools(shown), width);
  await page.waitForTimeout(100);
  return readLines(page);
};

/** How many lines an output starts with, and how many it has halfway through its line's opening. */
const OUTPUTS = [
  [5, 12],
  [5, 2],
];
/** How far a height may stand from another: rounding to whole pixels. */
const CLOSE_PX = 1;

/**
 * Opens a command's line and changes its output halfway, with the opening held there from the moment
 * it is made, so a runner that draws no frame for longer than an opening takes reads the same. Reads
 * the height before the change, the height once the opening took it in, where the opening then ends,
 * and the height the output rests at.
 */
const changeHalfway = async (page, [from, to]) => {
  await holdOpenings(page);
  return page.evaluate(
    async ({ from, to }) => {
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      const frames = async (count) => {
        for (let at = 0; at < count; at += 1) await frame();
      };
      const line = `${String(from)}-${String(to)}`;
      globalThis.__layout.toolOutput(line, from);
      await frame();
      const box = document.querySelector(`[data-output="${line}"]`);
      const height = () => box.getBoundingClientRect().height;
      const closed = height();
      box.querySelector("[aria-expanded]").click();
      const opening = () =>
        box
          .getAnimations({ subtree: true })
          .find(({ effect }) => effect.getKeyframes().some((key) => "height" in key));
      while (opening() === undefined) await frame();
      globalThis.__openings.at(0.5);
      const before = height();
      globalThis.__layout.toolOutput(line, to);
      // The change is laid out, told of, and taken in on the frame after.
      await frames(3);
      const after = height();
      const ends = Number.parseFloat(opening().effect.getKeyframes().at(-1).height);
      globalThis.__openings.run();
      while (opening() !== undefined) await frame();
      return { before, after, ends: closed + ends, rests: height() };
    },
    { from, to },
  );
};

export const toolLineChecks = {
  "a line whose output changes while it opens goes on to the new height": async (page) => {
    for (const output of OUTPUTS) {
      const { before, after, ends, rests } = await changeHalfway(page, output);
      const at = `${String(output[0])} lines that become ${String(output[1])}`;
      assert.ok(
        Math.abs(after - before) <= CLOSE_PX,
        `${at}: the line went from ${String(before)} to ${String(after)} px in one frame`,
      );
      assert.ok(
        Math.abs(ends - rests) <= CLOSE_PX,
        `${at}: the opening ends at ${String(ends)} px, and the line rests at ${String(rests)} px`,
      );
    }
  },
  "a tool line is one line, whole when its words fit and cut with an ellipsis when not": async (
    page,
  ) => {
    for (const width of [480, 240]) {
      const lines = await showTools(page, width);
      const one = lines.read.height;
      for (const [line, { height, past, cut }] of Object.entries(lines)) {
        assert.ok(
          height < one * 1.5,
          `at ${width} px the ${line} line is ${height} px high, a Read line ${one} px`,
        );
        assert.ok(past < 0.5, `at ${width} px the ${line} line's words run ${past} px past it`);
        for (const words of cut) {
          assert.ok(words.inline, `at ${width} px "${words.words}" is cut with a block inside`);
          assert.ok(words.hidden, `at ${width} px "${words.words}" overflows without clipping`);
        }
      }
      if (width !== 480) continue;
      for (const line of FITS)
        assert.deepEqual(lines[line].cut, [], `at ${width} px the ${line} line is cut`);
      for (const line of RUNS_PAST)
        assert.ok(lines[line].cut.length > 0, `at ${width} px the ${line} line ends uncut`);
    }
  },
};
