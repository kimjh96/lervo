// Reading the arrival fades a layout page starts (ADE motion, "Space"). A list row fades on its
// space's clock through the Web Animations API (`fadeItem` in @lervo/ui), which fires no
// `animationstart` and carries no animation name, so the checks that counted the CSS arrival
// animations by name saw none once the rows moved to it (#1421). The page's `animate` is wrapped
// once, and each fade that starts an element from nothing and leaves it shown is kept.
/* global Element -- handed to the page */

/** Starts keeping, from none, the arrival fades the page starts; read them with `arrivalFades`. */
export const keepArrivalFades = (page) =>
  page.evaluate(() => {
    globalThis.__arrivalFades = [];
    if (globalThis.__arrivalFadesKept === true) return;
    globalThis.__arrivalFadesKept = true;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      const animation = animate.call(this, keyframes, options);
      const frames = Array.isArray(keyframes) ? keyframes : [];
      const from = Number(frames[0]?.opacity);
      const to = frames.length > 1 ? Number(frames.at(-1)?.opacity) : undefined;
      if (from === 0 && to !== 0) globalThis.__arrivalFades.push(animation);
      return animation;
    };
  });

/** How many arrival fades the page has started since `keepArrivalFades`. */
export const arrivalFades = (page) => page.evaluate(() => globalThis.__arrivalFades.length);
