import { afterEach, describe, expect, it, vi } from "vitest";

import { motion } from "@lervo/design-tokens";
import { fadeItem } from "../src/motion/item-fade";

/** An element that records the fades run on it, without a DOM. */
function element() {
  const runs: { keyframes: Keyframe[]; options: KeyframeAnimationOptions }[] = [];
  const fake = {
    animate: (keyframes: Keyframe[], options: KeyframeAnimationOptions) => {
      runs.push({ keyframes, options });
      return { cancel: () => undefined };
    },
  };
  return { runs, element: fake as unknown as HTMLElement };
}

const reduce = (matches: boolean) =>
  vi.stubGlobal("matchMedia", () => ({ matches }) as MediaQueryList);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a list item's fade", () => {
  it("fades an arrival in from nothing over enter, on the fade easing, to the item's own opacity", () => {
    const { runs, element: item } = element();
    expect(fadeItem(item, "arrive", 1)).not.toBeNull();
    expect(runs).toEqual([
      {
        keyframes: [{ opacity: 0, offset: 0 }],
        options: { duration: motion.enterMs, easing: motion.fadeEasing },
      },
    ]);
  });

  it("rises a message by the rise token through translate, so its placing transform stays", () => {
    vi.stubGlobal("getComputedStyle", () => ({ getPropertyValue: () => " 4px" }));
    const { runs, element: item } = element();
    fadeItem(item, "arrive", 1, true);
    expect(runs[0]?.keyframes).toEqual([{ opacity: 0, offset: 0, translate: "0 4px" }]);
  });

  it("fades a leaving out from the opacity on screen over leave, and holds its end", () => {
    const { runs, element: item } = element();
    fadeItem(item, "leave", 0.4);
    expect(runs).toEqual([
      {
        keyframes: [{ opacity: 0.4 }, { opacity: 0 }],
        options: { duration: motion.leaveMs, easing: motion.fadeEasing, fill: "forwards" },
      },
    ]);
  });

  it("fades a return in from where it was over the whole of enter, the clock its space reopens on", () => {
    const { runs, element: item } = element();
    fadeItem(item, "return", 0.25);
    expect(runs).toEqual([
      {
        keyframes: [{ opacity: 0.25, offset: 0 }],
        options: { duration: motion.enterMs, easing: motion.fadeEasing },
      },
    ]);
    // An item that was still whole has nothing left to fade.
    expect(fadeItem(item, "return", 1)).toBeNull();
    expect(runs).toHaveLength(1);
  });

  it("under reduced motion runs only the leaving, at once, so a leaving row never shows whole", () => {
    reduce(true);
    const { runs, element: item } = element();
    expect(fadeItem(item, "arrive", 1)).toBeNull();
    expect(fadeItem(item, "return", 0.5)).toBeNull();
    fadeItem(item, "leave", 1);
    expect(runs).toEqual([
      {
        keyframes: [{ opacity: 1 }, { opacity: 0 }],
        options: { duration: 0, easing: motion.fadeEasing, fill: "forwards" },
      },
    ]);
  });

  it("runs nothing without the Web Animations API", () => {
    expect(fadeItem({} as HTMLElement, "leave", 1)).toBeNull();
  });
});
