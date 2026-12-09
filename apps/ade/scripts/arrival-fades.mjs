// Reading the arrival fades a layout page starts (ADE motion, "Space"). A list row fades on its
// space's clock through the Web Animations API (`fadeItem` in @lervo/ui), which fires no
// `animationstart` and carries no animation name, so the checks that counted the CSS arrival
// animations by name saw none once the rows moved to it (#1421). The page's `animate` is wrapped
// once, and each fade that starts an element from nothing and leaves it shown is kept with the
// element it plays on.
//
// A fade's keyframes alone cannot tell an arrival from a row that returns from nothing:
// `fadeItem("return", 0)` and an arrival without a rise both start at opacity 0 (Orin,
// pli_46100a74). A row returns only while it leaves (`ItemFade`), so a fade from nothing counts as an
// arrival unless the element's last fade was a leaving, one that ends at nothing. Counting only an
// element's first fade instead let an arrival that replays on the same row pass (Orin, A3 and A6).
/* global Element -- handed to the page */

/** Starts keeping, from none, the arrival fades the page starts; read them with `arrivalFades`. */
export const keepArrivalFades = (page) =>
  page.evaluate(() => {
    globalThis.__arrivalFades = [];
    globalThis.__leaving = new WeakSet();
    if (globalThis.__arrivalFadesKept === true) return;
    globalThis.__arrivalFadesKept = true;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      const animation = animate.call(this, keyframes, options);
      const frames = Array.isArray(keyframes) ? keyframes : [];
      // An animation that names no opacity, such as a leaving row's height, neither leaves nor
      // returns; it once cleared the leaving mark and a return from nothing counted (Orin).
      if (!frames.some((frame) => frame?.opacity !== undefined)) return animation;
      const from = Number(frames[0]?.opacity);
      const to = frames.length > 1 ? Number(frames.at(-1)?.opacity) : undefined;
      const returning = globalThis.__leaving.has(this);
      if (to === 0) globalThis.__leaving.add(this);
      else globalThis.__leaving.delete(this);
      if (!returning && from === 0 && to !== 0) globalThis.__arrivalFades.push(this);
      return animation;
    };
  });

/**
 * The elements whose arrival fades the page has started since `keepArrivalFades`, in order, each as
 * its tag and its text, so a scene says which element arrived and not only how many.
 */
export const arrivalFades = (page) =>
  page.evaluate(() =>
    globalThis.__arrivalFades.map((element) => ({
      tag: element.tagName,
      text: element.textContent ?? "",
    })),
  );
