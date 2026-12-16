// Which motions a leaving waits for (ADE motion, principle 13 and "A control's state").
import { describe, expect, it } from "vitest";

import { fadesOf, LAYER } from "../src/motion/leaving";

/** A node as `fadesOf` walks it: whether it marks a Presence layer, and its parent. */
class FakeNode {
  readonly animations: unknown[] = [];
  constructor(
    readonly parentElement: FakeNode | null,
    private readonly layer = false,
  ) {}
  hasAttribute(name: string) {
    return this.layer && name === LAYER;
  }
  getAnimations() {
    return this.animations;
  }
}

/** A motion on a target, as WebKit reports one: a stylesheet animation or a transition. */
const motionOn = (target: FakeNode, kind: object, iterations = 1) => ({
  ...kind,
  effect: { target, getComputedTiming: () => ({ iterations }) },
});

const fadesIn = (layer: FakeNode, motions: unknown[]) => {
  layer.animations.push(...motions);
  return fadesOf(layer as unknown as Element);
};

describe("the fades a leaving waits for", () => {
  it("are its own and those of what it holds", () => {
    const layer = new FakeNode(null, true);
    const surface = new FakeNode(layer);
    const own = motionOn(layer, { animationName: "lervo-leave" });
    const glass = motionOn(surface, { animationName: "lervo-glass-close" });
    expect(fadesIn(layer, [own, glass])).toEqual([own, glass]);
  });

  it("never include a control's state transition, which the leaving's inert can cancel", () => {
    const layer = new FakeNode(null, true);
    const button = new FakeNode(layer);
    const own = motionOn(layer, { animationName: "lervo-leave" });
    const fill = motionOn(button, { transitionProperty: "background-color" });
    expect(fadesIn(layer, [own, fill])).toEqual([own]);
  });

  it("never include a loop, which never ends, or a nested layer's own fade", () => {
    const layer = new FakeNode(null, true);
    const nested = new FakeNode(layer, true);
    const own = motionOn(layer, { animationName: "lervo-leave" });
    const loop = motionOn(layer, { animationName: "lervo-working" }, Infinity);
    const inner = motionOn(nested, { animationName: "lervo-leave" });
    expect(fadesIn(layer, [own, loop, inner])).toEqual([own]);
  });
});
