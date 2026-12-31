// Reads where the sidebar's rows, its footer, and the welcome stand in every frame of a launch, and
// says what must hold of those places (`check-launch.mjs`).
/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
import assert from "node:assert/strict";

/** Places closer than this are the same place. */
export const SAME_PX = 0.5;
/** A frame that took longer than two was held back by the machine. */
const HELD_FRAME_MS = 34;

/** Reads, in every frame, where each named element in view stands, until `readMs`. */
export const read = (page, readMs) =>
  page.evaluate(async (readMs) => {
    /** The strengths below whole of the element and what holds it. */
    const fadesOver = (element) => {
      const found = [];
      for (let at = element; at !== null; at = at.parentElement) {
        const opacity = Number(getComputedStyle(at).opacity);
        if (opacity < 1) found.push(opacity);
      }
      return found;
    };
    const seen = {};
    while (performance.now() < readMs) {
      await new Promise((done) => requestAnimationFrame(done));
      const at = performance.now();
      const sidebar = document.querySelector("nav");
      if (sidebar === null) continue;
      const width = sidebar.getBoundingClientRect().width;
      const named = [
        ...[...sidebar.querySelectorAll("button, h2, h3")].map((element) => [
          element.textContent.trim(),
          element,
        ]),
        ...[...sidebar.querySelectorAll('[role="status"]')]
          .filter((element) => element.textContent !== "")
          .map((element) => ["wait", element]),
        ...[...sidebar.querySelectorAll('[role="alert"]')]
          .filter((element) => element.textContent !== "")
          .map((element) => ["failure", element]),
        ...[...document.querySelectorAll("main h1")].map((element) => ["heading", element]),
      ];
      (seen.sidebar ??= []).push({ at, width, listed: sidebar.querySelector("button") !== null });
      for (const [name, element] of named) {
        const fades = fadesOver(element);
        if (name === "" || fades.includes(0)) continue;
        const { left, top, height } = element.getBoundingClientRect();
        if (height > 0) (seen[name] ??= []).push({ at, left, top, height, fades: fades.length });
      }
    }
    return seen;
  }, readMs);

export const rowOf = (seen, name) => {
  const key = Object.keys(seen).find((text) => text.includes(name));
  assert.ok(key !== undefined, `"${name}" never showed: ${Object.keys(seen).join(" | ")}`);
  return seen[key];
};
export const movedAlong = (places, side) =>
  Math.max(...places.map((place) => Math.abs(place[side] - places[0][side])));
const movedBy = (places) => Math.max(movedAlong(places, "left"), movedAlong(places, "top"));
/** Asserts that each named element stood in one place for as long as it showed. */
export const stood = (seen, ...names) => {
  for (const name of names) {
    const moved = movedBy(rowOf(seen, name));
    assert.ok(moved < SAME_PX, `"${name}" moved ${moved.toFixed(1)} px`);
  }
};
/** Asserts that the words of the sidebar's footer never move sideways nor wrap anew. */
export const footerKept = (seen, ...names) => {
  for (const name of names) {
    const places = rowOf(seen, name);
    for (const [what, moved] of [
      ["moved", movedAlong(places, "left")],
      ["changed its height", movedAlong(places, "height")],
    ])
      assert.ok(moved < SAME_PX, `"${name}" ${what} ${moved.toFixed(1)} px`);
  }
};
export const cameAt = (seen, name) => rowOf(seen, name)[0].at;
/** Asserts that the named elements all showed from the same frame on. */
export const together = (seen, ...names) => {
  const times = names.map((name) => cameAt(seen, name));
  assert.ok(
    Math.max(...times) === Math.min(...times),
    `not together: ${names.map((name, index) => `${name} ${times[index].toFixed(0)} ms`).join(", ")}`,
  );
  // Two fades inside each other would show their product, fainter than what stands beside it.
  for (const name of names)
    assert.ok(
      rowOf(seen, name).every(({ fades }) => fades <= 1),
      `"${name}" fades inside what fades`,
    );
};
/** Asserts that an element slid to its new place instead of taking it in one frame. */
export const slid = (seen, name) => {
  const places = rowOf(seen, name);
  const way = movedAlong(places, "top");
  assert.ok(way > SAME_PX, `"${name}" never moved`);
  for (const [index, { at, top }] of places.slice(1).entries()) {
    const before = places[index];
    // A frame the machine held back shows more of the way.
    if (at - before.at > HELD_FRAME_MS) continue;
    const step = Math.abs(top - before.top);
    assert.ok(step < way / 2, `"${name}" jumped ${step.toFixed(1)} of ${way.toFixed(1)} px`);
  }
};
