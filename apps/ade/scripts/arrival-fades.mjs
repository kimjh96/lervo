// Reading the arrival fades a layout page starts (ADE motion, "Space"), by either way an element
// fades in. A list row fades on its space's clock through the Web Animations API (`fadeItem` in
// @lervo/ui), which fires no `animationstart` and carries no animation name, so the checks that
// counted the CSS arrival animations by name saw none once the rows moved to it (#1421). The
// page's `animate` is wrapped once, and each fade that starts an element from nothing and leaves it
// shown is kept. A list row's CSS arrivals (`lervo-arrive`, `lervo-appear` in `motion.css`) are
// kept too, as each starts: an element that holds one plays it again whenever it moves, so a check
// that read only Web Animations would pass a row that went back to a CSS fade and replayed it.
// Only those on or inside a row (`li`) count: a view's layer appears with `lervo-appear` as the
// project crossfades, and that is no row arriving.
/* global document, Element -- handed to the page */

/** The CSS animations that fade an element in from nothing (`packages/ui/src/motion.css`). */
const CSS_ARRIVALS = ["lervo-arrive", "lervo-appear"];

/** Starts keeping, from none, the arrival fades the page starts; read them with `arrivalFades`. */
export const keepArrivalFades = (page) =>
  page.evaluate((names) => {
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
    document.addEventListener(
      "animationstart",
      (event) => {
        if (!names.includes(event.animationName) || event.target.closest("li") === null) return;
        const pseudo = event.pseudoElement || null;
        const animation = event.target
          .getAnimations({ subtree: true })
          .find(
            (each) =>
              each.animationName === event.animationName &&
              each.effect?.target === event.target &&
              (each.effect?.pseudoElement ?? null) === pseudo,
          );
        // A fade with no duration has ended by the time its start is dispatched.
        globalThis.__arrivalFades.push(animation ?? { finished: Promise.resolve() });
      },
      true,
    );
  }, CSS_ARRIVALS);

/** How many arrival fades the page has started since `keepArrivalFades`. */
export const arrivalFades = (page) => page.evaluate(() => globalThis.__arrivalFades.length);
