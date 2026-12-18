// The shape under the row a reader holds in the layout check's conversation: the row, what stands
// below it, and the room under the rows, each by its height. A step whose held row moved by more
// than the reader scrolled names the part whose height changed under it, so a stray that shows
// once in many runs says its cause in its own log (pli_f3e5b743).
/* global getComputedStyle -- handed to the page */

/**
 * Gives the page `__shape(row)`: the parts from `row` down, in order, each `[name, { kind, height
 * }]`, or null once the row left the page. A row is named by its index, a space between rows by the
 * row above it, and the rows' end padding and the room under them by their role.
 */
export const watchShapes = (page) =>
  page.evaluate(() => {
    globalThis.__shape = (held) => {
      if (held?.isConnected !== true) return null;
      const parts = [];
      let name = null;
      for (let part = held; part !== null; part = part.nextElementSibling) {
        const index = part.getAttribute("data-index");
        name = index === null ? `${String(name)} gap` : `row ${index}`;
        const kind = part.getAttribute("data-kind");
        parts.push([name, { kind, height: part.getBoundingClientRect().height }]);
      }
      const rows = held.parentElement;
      const padding = parseFloat(getComputedStyle(rows).paddingBlockEnd);
      parts.push(["padding", { kind: null, height: padding }]);
      const end = rows.nextElementSibling;
      if (end !== null) parts.push(["end room", { kind: null, height: end.offsetHeight }]);
      return parts;
    };
  });

/** A height to a tenth of a pixel, or null for a part that was not there. */
const tenth = (part) => (part === undefined ? null : Math.round(part.height * 10) / 10);

/**
 * The parts whose height differs between two shapes of `__shape`, each with its kind and its
 * heights before and after; a part that came or left has null on the side it was missing from.
 * Null when either shape is missing.
 */
export function changedParts(from, to) {
  if (from === null || to === null) return null;
  const before = new Map(from);
  const after = new Map(to);
  const parts = [];
  for (const name of new Set([...before.keys(), ...after.keys()])) {
    const was = before.get(name);
    const is = after.get(name);
    if (was?.height === is?.height) continue;
    parts.push({ part: name, kind: (is ?? was).kind, from: tenth(was), to: tenth(is) });
  }
  return parts;
}
