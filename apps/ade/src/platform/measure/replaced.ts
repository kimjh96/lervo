// What the list replaced in view while a measured reader moved through the conversation
// (pli_a6c47ffe). A row the reader keeps in view should keep its elements while a page lands above
// it: an element taken out and put back in the same commit is drawn again from nothing, and an
// image or a fading place inside it can show blank for a frame. `reading.ts` reads where rows
// stand; this module only hears which elements the list took out of rows that stayed in view.

import { rounded } from "./page";

/** The most replacements a run names; the count covers them all. */
const NAMED_REPLACED = 24;

/** The attribute that marks a row of the list with its index, newest first. */
const ROW = "[data-index]";

/**
 * The replacements heard in view: `count` every element the list took out of a row that stayed in
 * view, and every row it took out and put back under the same index, and `named` the first of
 * them, when and where.
 */
export interface Replaced {
  count: () => number;
  named: () => readonly string[];
  stop: () => void;
}

/** Whether `element` stands at least partly inside the log's visible box. */
function inView(log: HTMLElement, element: Element): boolean {
  const view = log.getBoundingClientRect();
  const box = element.getBoundingClientRect();
  return box.height > 0 && box.bottom > view.top && box.top < view.bottom;
}

/** An element as a short name: its tag and its first class, which names its module's style. */
function nameOf(element: Element): string {
  const [first] = element.classList;
  return first === undefined
    ? element.tagName.toLowerCase()
    : `${element.tagName.toLowerCase()}.${first}`;
}

/** Counts what the list replaces in view inside `log` until `stop`. */
export function countReplaced(log: HTMLElement): Replaced {
  let count = 0;
  const named: string[] = [];
  const started = performance.now();
  const note = (what: string) => {
    count += 1;
    if (named.length < NAMED_REPLACED)
      named.push(`${String(rounded(performance.now() - started))} ms ${what}`);
  };
  const observer = new MutationObserver((records) => {
    // React may take a row out and put its new one in through separate records of one commit.
    const rowsOut = new Set<string>();
    for (const record of records) {
      if (!(record.target instanceof Element) || !record.target.isConnected) continue;
      const removed = Array.from(record.removedNodes).filter(
        (node): node is Element => node instanceof Element,
      );
      const row = record.target.closest(ROW);
      if (row === null) {
        for (const element of removed) {
          const index = element.getAttribute("data-index");
          if (index !== null) rowsOut.add(index);
        }
        continue;
      }
      // An element inside a row that stays: what it drew is drawn again from nothing.
      if (!inView(log, row)) continue;
      for (const element of removed)
        note(`${nameOf(element)} in row ${row.getAttribute("data-index") ?? "?"}`);
    }
    // A row the list took out and put back under the same index was mounted again whole.
    for (const index of rowsOut) {
      const again = log.querySelector(`[data-index="${index}"]`);
      if (again !== null && inView(log, again)) note(`row ${index} mounted again`);
    }
  });
  observer.observe(log, { childList: true, subtree: true });
  return {
    count: () => count,
    named: () => named,
    stop: () => observer.disconnect(),
  };
}
