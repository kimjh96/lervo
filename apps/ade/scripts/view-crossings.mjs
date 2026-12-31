// Changes of view on the page of `test/harness/views`, read at set times of their crossing
// (`check-views.mjs`): it seeks the page's animations to each time instead of waiting for frames.
/* global document, getComputedStyle, requestAnimationFrame -- handed to the page */
import { settle } from "./page-settle.mjs";

/** The times of a crossing to read, in milliseconds from the change. */
export const TIMES = [0, 25, 50, 75, 100, 125, 150, 175, 200, 250, 300, 350];

/**
 * Changes the view and reads the crossing: as it first stands, then at each time. For every glass
 * surface it reads the opacity of the layers it sits in, its blur radius, its tint's alpha, its
 * transform, and whether both views share it; and how visible the old view's words still are.
 */
export const cross = (page, view, times = TIMES) =>
  page.evaluate(
    ([name, times]) => {
      const chain = (element) => {
        let opacity = 1;
        for (let box = element; box !== null; box = box.parentElement)
          opacity *= Number(getComputedStyle(box).opacity);
        return opacity;
      };
      const read = (at) => {
        const glass = [...document.querySelectorAll("[data-glass]")].map((element) => {
          // A floating surface's glass is the layer under what it holds, not its own box; only the
          // blur behind a modal is a box of its own.
          const under = element.getAttribute("data-glass") === "backdrop" ? null : "::before";
          const style = getComputedStyle(element, under);
          const tint = /rgba?\(([^)]*)\)/u.exec(style.backgroundColor)?.[1].split(",") ?? [];
          return {
            layer: element.closest("[data-leaving]") === null ? "arriving" : "leaving",
            opacity: chain(element),
            blur: Number(/blur\(([\d.]+)px\)/u.exec(style.backdropFilter)?.[1] ?? 0),
            alpha: tint.length === 4 ? Number(tint[3]) : tint.length === 3 ? 1 : 0,
            transform: getComputedStyle(element).transform,
            shared: element.hasAttribute("data-shared"),
          };
        });
        const leaving = [...document.querySelectorAll("[data-leaving] p")];
        const words = leaving.map(chain);
        const texts = {};
        for (const p of leaving) {
          const text = p.textContent.trim();
          texts[text] = Math.max(texts[text] ?? 0, chain(p));
        }
        const arriving = [...document.querySelectorAll("[data-views] > :not([data-leaving]) p")];
        return {
          at,
          glass,
          words: words.length === 0 ? null : Math.max(...words),
          texts,
          arriving: Math.max(0, ...arriving.map(chain)),
        };
      };
      globalThis.__views.show(name);
      const first = read("first");
      const animations = document.getAnimations();
      return {
        first,
        samples: times.map((time) => {
          for (const animation of animations) animation.currentTime = time;
          return read(time);
        }),
      };
    },
    [view, times],
  );

/** Shows `from`, lets it settle, then changes to `to`. */
export async function change(page, from, to) {
  await page.evaluate((view) => globalThis.__views.show(view), from);
  await settle(page);
  return cross(page, to);
}

/**
 * Shows a view and holds its arrival `at` a time, and gives how much of its `words` shows there. It is
 * paused where it is sought: running, the arrival went on in the runner's own time until the cut, and a
 * slow runner cut a whole view (CI run 47647369429, pli_6d1cb68b). It is paused in the frame that
 * starts it, after that start: paused before, the frame set it running again (pli_0d6234eb).
 */
export const showHeld = (page, view, at, words) =>
  page.evaluate(
    async ([name, at, words]) => {
      globalThis.__views.show(name);
      // The page asks for that frame as it hears of the change, before this goes on.
      await null;
      await new Promise((started) => requestAnimationFrame(started));
      for (const animation of document.getAnimations()) {
        animation.pause();
        animation.currentTime = at;
      }
      const shown = [...document.querySelectorAll("[data-views] > :not([data-leaving]) p")];
      const chain = (element) => {
        let opacity = 1;
        for (let box = element; box !== null; box = box.parentElement)
          opacity *= Number(getComputedStyle(box).opacity);
        return opacity;
      };
      return Math.max(0, ...shown.filter((p) => p.textContent.includes(words)).map(chain));
    },
    [view, at, words],
  );
