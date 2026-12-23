import { describe, expect, it } from "vitest";

import { letGoOfEnded, motionsOf, rememberMotions } from "../src/motion/ended";

/** A motion as WebKit keeps one: `cancel` makes it idle and leaves its timeline in place. */
class FakeMotion {
  playState: AnimationPlayState = "running";
  timeline: object | null = {};
  effect: { target: object; getComputedTiming: () => { progress: number | null } } | null;
  finished: Promise<unknown>;
  #end: () => void = () => {};
  constructor(
    page: object,
    readonly element = { isConnected: true, ownerDocument: page },
    /** The progress an ended motion keeps, as one that fills forwards does. */
    kept: number | null = null,
  ) {
    this.effect = {
      target: element,
      getComputedTiming: () => ({ progress: this.playState === "finished" ? kept : 0.5 }),
    };
    this.finished = new Promise((resolve) => (this.#end = () => resolve(this)));
  }
  /** Its time is up; whoever waits for its end hears it only with `settle`. */
  finish() {
    this.playState = "finished";
  }
  settle() {
    this.#end();
  }
  cancel() {
    this.playState = "idle";
  }
}

const settled = () => new Promise((resolve) => setTimeout(resolve));

/** Reads a motion as the design system does, through its element. */
const read = (motion: FakeMotion) =>
  motionsOf({ getAnimations: () => [motion] } as unknown as Element);

function motions(kept: number | null = null) {
  const page = {} as Document;
  const stop = rememberMotions(page);
  const motion = new FakeMotion(page, undefined, kept);
  read(motion);
  return { page, motion, stop };
}

describe("a motion script met", () => {
  it("keeps its timeline while it runs, though its element left", async () => {
    const { page, motion } = motions();
    motion.element.isConnected = false;
    letGoOfEnded(page);
    await settled();
    expect([motion.timeline, motion.playState]).toEqual([{}, "running"]);
  });

  it("is let go once it was cancelled", () => {
    const { page, motion } = motions();
    motion.cancel();
    letGoOfEnded(page);
    expect(motion.timeline).toBeNull();
  });

  it("is let go once it ended, only after its end was told, and reads as idle", async () => {
    const { page, motion } = motions();
    motion.finish();
    letGoOfEnded(page);
    await settled();
    expect([motion.timeline, motion.playState]).toEqual([{}, "finished"]);
    motion.settle();
    await settled();
    expect([motion.timeline, motion.playState]).toEqual([null, "idle"]);
  });

  it("keeps an end it holds on screen until its element leaves the page", async () => {
    const { page, motion } = motions(1);
    motion.finish();
    motion.settle();
    letGoOfEnded(page);
    await settled();
    expect(motion.playState).toBe("finished");
    motion.element.isConnected = false;
    letGoOfEnded(page);
    await settled();
    expect(motion.timeline).toBeNull();
  });

  it("stays when whoever waited for its end started it again, and goes after that run", async () => {
    const { page, motion } = motions();
    motion.finish();
    void motion.finished.then(() => (motion.playState = "running"));
    letGoOfEnded(page);
    motion.settle();
    await settled();
    expect(motion.timeline).toEqual({});
    motion.finish();
    letGoOfEnded(page);
    await settled();
    expect(motion.timeline).toBeNull();
  });

  it("loses its effect where its timeline cannot be written", () => {
    const { page, motion } = motions();
    const timeline = {};
    Object.defineProperty(motion, "timeline", { get: () => timeline });
    motion.cancel();
    letGoOfEnded(page);
    expect([motion.timeline, motion.effect]).toEqual([timeline, null]);
  });

  it("is not kept by a page that lets none go", () => {
    const { page, motion, stop } = motions();
    stop();
    read(motion);
    motion.cancel();
    letGoOfEnded(page);
    expect(motion.timeline).toEqual({});
  });
});
