import { afterEach, describe, expect, it, vi } from "vitest";

import {
  holdStill,
  onItsWay,
  startMotion,
  startMotionsOnTheirFrame,
  startOnItsFrame,
} from "../src/motion/first-frame";

/** A view that runs the next frame's callbacks when `frame` is called, at the timeline's time. */
function view() {
  const callbacks: (() => void)[] = [];
  const timeline = { currentTime: 100 };
  return {
    timeline,
    window: { requestAnimationFrame: (done: () => void) => callbacks.push(done) },
    frame: (at: number) => {
      timeline.currentTime = at;
      callbacks.splice(0).forEach((done) => done());
    },
  };
}

class FakeElement {
  animations: FakeAnimation[] = [];
  ownerDocument: { defaultView: unknown };
  constructor(window: unknown = null) {
    this.ownerDocument = { defaultView: window };
  }
  getAnimations() {
    return this.animations;
  }
}

/**
 * An animation as WebKit runs one: made in a task, it waits to start with no start time; a start
 * time of nothing holds it at its time, and a start time runs it from the timeline.
 */
class FakeAnimation {
  playState: AnimationPlayState = "running";
  pending = true;
  playbackRate = 1;
  currentTime: number | null = 0;
  animationName: string;
  #start: number | null = null;
  readonly effect;
  timeline: { currentTime: number };
  constructor(
    timeline: { currentTime: number },
    target: FakeElement,
    { name = "lervo-appear", delay = 0, iterations = 1, duration = 200 } = {},
  ) {
    this.timeline = timeline;
    this.animationName = name;
    this.effect = {
      target,
      pseudoElement: null,
      getTiming: () => ({ delay }),
      getComputedTiming: () => ({
        iterations,
        duration,
        localTime: this.currentTime,
        endTime: delay + duration * iterations,
      }),
    };
    target.animations.push(this);
  }
  get startTime() {
    return this.#start;
  }
  set startTime(value: number | null) {
    this.#start = value;
    this.pending = false;
    if (value === null) this.playState = "paused";
    else {
      this.playState = "running";
      this.currentTime = (this.timeline.currentTime - value) * this.playbackRate;
    }
  }
  /** Runs it `ran` ms into its own time, as a frame that shows it late reads it. */
  running(ran: number) {
    this.startTime = this.timeline.currentTime - ran;
    return this;
  }
  pause() {
    this.playState = "paused";
  }
  cancel() {
    this.playState = "idle";
  }
  finish() {
    this.#start = this.timeline.currentTime - 200;
    this.playState = "finished";
    this.currentTime = 200;
  }
}

/** A page that keeps its start listeners, its change observer, and its motions. */
function page(window: ReturnType<typeof view>["window"]) {
  const listeners = new Map<string, (event: Event) => void>();
  const animations: FakeAnimation[] = [];
  const observers: { changed: () => void; watching: boolean }[] = [];
  class Observer {
    entry: { changed: () => void; watching: boolean };
    constructor(changed: () => void) {
      this.entry = { changed, watching: false };
      observers.push(this.entry);
    }
    observe() {
      this.entry.watching = true;
    }
    disconnect() {
      this.entry.watching = false;
    }
  }
  return {
    listeners,
    animations,
    change: () => observers.filter((o) => o.watching).forEach((o) => o.changed()),
    page: {
      addEventListener: (type: string, listener: (event: Event) => void) =>
        listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
      getAnimations: () => animations,
      documentElement: {},
      defaultView: { ...window, MutationObserver: Observer },
    } as unknown as Document,
  };
}

const started = (target: FakeElement, animationName: string) =>
  ({ target, animationName, pseudoElement: "" }) as unknown as Event;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a stylesheet motion that no change started", () => {
  function bound() {
    vi.stubGlobal("Element", FakeElement);
    const frames = view();
    const { listeners, page: motionPage } = page(frames.window);
    startMotionsOnTheirFrame(motionPage);
    const target = new FakeElement(frames.window);
    const start = (name = "lervo-appear") =>
      listeners.get("animationstart")?.(started(target, name));
    return { frames, target, start };
  }

  it("moves back to its start as it first shows", () => {
    const { frames, target, start } = bound();
    const fade = new FakeAnimation(frames.timeline, target).running(53);
    start();
    expect(fade.currentTime).toBe(0);
  });

  it("keeps its delay, and moves only what ran after it", () => {
    const { frames, target, start } = bound();
    const fade = new FakeAnimation(frames.timeline, target, { delay: 30 }).running(80);
    start();
    expect(fade.currentTime).toBe(30);
  });

  it("keeps the time of a motion that ended or paused before its start came", () => {
    const { frames, target, start } = bound();
    const ended = new FakeAnimation(frames.timeline, target);
    ended.finish();
    start();
    const paused = new FakeAnimation(frames.timeline, target).running(80);
    paused.playState = "paused";
    start();
    expect([ended.currentTime, paused.currentTime]).toEqual([200, 80]);
  });

  it("keeps a loop's time, and every motion the event did not name", () => {
    const { frames, target, start } = bound();
    const loop = new FakeAnimation(frames.timeline, target, {
      name: "lervo-working",
      iterations: Infinity,
    }).running(400);
    const other = new FakeAnimation(frames.timeline, target, { name: "lervo-leave" }).running(120);
    start("lervo-working");
    expect([loop.currentTime, other.currentTime]).toEqual([400, 120]);
  });
});

describe("a stylesheet motion a change to the page started", () => {
  function bound() {
    const frames = view();
    const bound = page(frames.window);
    const unbind = startMotionsOnTheirFrame(bound.page);
    const motion = (options?: ConstructorParameters<typeof FakeAnimation>[2]) => {
      const animation = new FakeAnimation(frames.timeline, new FakeElement(frames.window), options);
      bound.animations.push(animation);
      return animation;
    };
    return { ...bound, frames, motion, unbind };
  }

  it("stays where it is held still before its first frame, until it is started again", () => {
    const { frames, motion, change } = bound();
    const fade = motion();
    change();
    holdStill(fade as unknown as Animation);
    frames.frame(116);
    expect([fade.playState, fade.startTime]).toEqual(["paused", null]);
    startOnItsFrame(fade as unknown as Animation);
    frames.frame(132);
    expect([fade.playState, fade.startTime]).toEqual(["running", 132]);
  });

  it("holds at its start through the task that made it and runs from its first frame", () => {
    const { frames, motion, change } = bound();
    const fade = motion();
    change();
    expect([fade.playState, fade.currentTime, onItsWay(fade as unknown as Animation)]).toEqual([
      "paused",
      0,
      true,
    ]);
    frames.frame(400);
    expect([fade.playState, fade.startTime, fade.currentTime]).toEqual(["running", 400, 0]);
  });

  it("leaves a motion that already runs, and a loop, on their own clocks", () => {
    const { frames, motion, change } = bound();
    const settled = motion().running(90);
    const loop = motion({ iterations: Infinity });
    change();
    frames.frame(400);
    expect([settled.startTime, loop.startTime, loop.pending]).toEqual([10, null, true]);
  });

  it("puts a sweep where the page's clock says it is, and leaves one that runs", () => {
    const { frames, motion, change } = bound();
    frames.timeline.currentTime = 4_100;
    const sweeps = ["lervo-sweep", "lervo-sweep-still"].map((name) =>
      motion({ name, iterations: Infinity, duration: 1_800 }),
    );
    change();
    expect(sweeps.map((sweep) => sweep.currentTime)).toEqual([500, 500]);
    frames.timeline.currentTime = 4_600;
    change();
    expect(sweeps.map((sweep) => sweep.startTime)).toEqual([3_600, 3_600]);
  });

  it("is let go with its element once it was cancelled and the page changed again", () => {
    const { page: document, motion, change } = bound();
    const fade = motion();
    fade.effect.target.ownerDocument = document as unknown as { defaultView: unknown };
    change();
    fade.playState = "idle";
    change();
    expect(fade.timeline).toBeNull();
  });

  it("holds nothing once unbound", () => {
    const { listeners, motion, change, unbind } = bound();
    unbind();
    const fade = motion();
    change();
    expect([fade.playState, [...listeners.keys()]]).toEqual(["running", []]);
  });
});

describe("a script motion", () => {
  /** An element whose `animate` makes a motion that waits to start, as WebKit's does. */
  function element() {
    const frames = view();
    const target = new FakeElement(frames.window);
    const played: KeyframeAnimationOptions[] = [];
    const made: FakeAnimation[] = [];
    Object.assign(target, {
      animate: (_keyframes: unknown, options: KeyframeAnimationOptions) => {
        played.push(options);
        const duration = Number(options.duration);
        made.push(new FakeAnimation(frames.timeline, target, { duration }));
        return made.at(-1);
      },
    });
    return { frames, target: target as unknown as Element, played, made };
  }

  it("holds at its start until its first frame, and runs from that frame", () => {
    const { frames, target, made } = element();
    startMotion(target, [{ opacity: 0 }, { opacity: 1 }], { duration: 160 });
    expect(made[0]?.playState).toBe("paused");
    frames.frame(350);
    expect([made[0]?.playState, made[0]?.startTime]).toEqual(["running", 350]);
  });

  it("keeps the end of a motion that ended before its frame", () => {
    const { frames, target, made } = element();
    startMotion(target, [{ opacity: 0 }], { duration: 160 });
    made[0]?.finish();
    frames.frame(350);
    expect([made[0]?.playState, made[0]?.currentTime]).toEqual(["finished", 200]);
  });

  it("ends at once under reduced motion, and is never held", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
    const { target, played, made } = element();
    startMotion(target, [{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: "ease-out" });
    expect([played, made[0]?.playState]).toEqual([
      [{ duration: 0, easing: "ease-out" }],
      "running",
    ]);
  });
});

describe("a motion on its way", () => {
  it("is one that runs or is held, not one that ended or was cancelled", () => {
    const ways = (["running", "paused", "finished", "idle"] as const).map((playState) =>
      onItsWay({ playState } as Animation),
    );
    expect([...ways, onItsWay(null)]).toEqual([true, true, false, false, false]);
  });
});
