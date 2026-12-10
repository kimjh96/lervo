import { afterEach, describe, expect, it, vi } from "vitest";

import { startMotion, startMotionsOnTheirFrame } from "../src/motion/first-frame";

class FakeElement {
  animations: unknown[] = [];
  getAnimations() {
    return this.animations;
  }
}

/** A running motion, `ran` ms into its own time when its first frame comes. */
function motionOf(
  target: FakeElement,
  ran: number,
  { name = "lervo-appear", delay = 0, iterations = 1, state = "running" } = {},
) {
  const animation = {
    animationName: name,
    playState: state,
    playbackRate: 1,
    currentTime: ran,
    effect: {
      target,
      pseudoElement: null,
      getTiming: () => ({ delay }),
      getComputedTiming: () => ({ iterations, localTime: animation.currentTime }),
    },
  };
  target.animations.push(animation);
  return animation;
}

/** A page that keeps the start listener bound to it. */
function page() {
  const listeners = new Map<string, (event: Event) => void>();
  return {
    listeners,
    page: {
      addEventListener: (type: string, listener: (event: Event) => void) =>
        listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
    } as unknown as Document,
  };
}

const started = (target: FakeElement, animationName: string) =>
  ({ target, animationName, pseudoElement: "" }) as unknown as Event;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a stylesheet motion's first frame", () => {
  it("moves a motion that started in a long task back to its start as it first shows", () => {
    vi.stubGlobal("Element", FakeElement);
    const { listeners, page: bound } = page();
    startMotionsOnTheirFrame(bound);
    const target = new FakeElement();
    const fade = motionOf(target, 53);
    listeners.get("animationstart")?.(started(target, "lervo-appear"));
    expect(fade.currentTime).toBe(0);
  });

  it("keeps a motion's delay, and moves only what ran after it", () => {
    vi.stubGlobal("Element", FakeElement);
    const { listeners, page: bound } = page();
    startMotionsOnTheirFrame(bound);
    const target = new FakeElement();
    const fade = motionOf(target, 80, { delay: 30 });
    listeners.get("animationstart")?.(started(target, "lervo-appear"));
    expect(fade.currentTime).toBe(30);
  });

  it("keeps a loop's time, and every motion the event did not name", () => {
    vi.stubGlobal("Element", FakeElement);
    const { listeners, page: bound } = page();
    startMotionsOnTheirFrame(bound);
    const target = new FakeElement();
    const loop = motionOf(target, 400, { name: "lervo-working", iterations: Infinity });
    const other = motionOf(target, 120, { name: "lervo-leave" });
    listeners.get("animationstart")?.(started(target, "lervo-working"));
    expect([loop.currentTime, other.currentTime]).toEqual([400, 120]);
  });

  it("stops moving motions once unbound", () => {
    const { listeners, page: bound } = page();
    startMotionsOnTheirFrame(bound)();
    expect([...listeners.keys()]).toEqual([]);
  });
});

describe("a script motion's first frame", () => {
  /** An element whose view runs the next frame's callbacks when `frame` is called. */
  function element(playState = "running") {
    const callbacks: (() => void)[] = [];
    const animation = { playState, playbackRate: 1, currentTime: 0 as number, effect: {} };
    const played: KeyframeAnimationOptions[] = [];
    const target = {
      ownerDocument: {
        defaultView: { requestAnimationFrame: (done: () => void) => callbacks.push(done) },
      },
      animate: (_keyframes: unknown, options: KeyframeAnimationOptions) => {
        played.push(options);
        return animation;
      },
    };
    animation.effect = { target };
    const frame = () => callbacks.splice(0).forEach((done) => done());
    return { animation, target: target as unknown as Element, frame, played };
  }

  it("starts again from its start on the next frame, the first that shows it", () => {
    const { animation, target, frame } = element();
    startMotion(target, [{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
    animation.currentTime = 60;
    frame();
    expect(animation.currentTime).toBe(0);
  });

  it("keeps the time of a motion that ended or paused before its frame", () => {
    const { animation, target, frame } = element("finished");
    startMotion(target, [{ opacity: 0 }], { duration: 0 });
    animation.currentTime = 160;
    frame();
    expect(animation.currentTime).toBe(160);
  });

  it("ends at once under reduced motion", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
    const { target, played } = element();
    startMotion(target, [{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
    expect(played).toEqual([{ duration: 0, easing: "ease-out" }]);
  });
});
