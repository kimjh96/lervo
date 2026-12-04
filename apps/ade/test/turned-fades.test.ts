import { describe, expect, it } from "vitest";

import { fadesOf } from "../src/ui/turned-fades";

/** A fake element tree and the animations its subtree runs, as WebKit reports them. */
function tree() {
  const layer = { parentElement: null } as unknown as Element;
  const glass = { parentElement: layer } as unknown as Element;
  const words = { parentElement: glass } as unknown as Element;
  const nested = { parentElement: words } as unknown as Element;
  const fade = (target: Element, iterations = 1) =>
    ({
      effect: { target, getComputedTiming: () => ({ iterations }) },
    }) as unknown as Animation;
  const animations = [fade(glass), fade(words), fade(nested), fade(words, Infinity)];
  (layer as unknown as { getAnimations: () => Animation[] }).getAnimations = () => animations;
  return { layer, animations };
}

describe("the fades a Presence layer turns around", () => {
  it("turns glass that rose around by its surface and its content, though the layer runs none", () => {
    const { layer, animations } = tree();
    expect(fadesOf(layer)).toEqual([animations[0], animations[1]]);
  });
});
