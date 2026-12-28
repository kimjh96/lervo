import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { wheelTaker } from "../src/features/conversation/view/conversation-list/wheel-taker";

/** An element of the page, which knows only what a wheel asks of it. */
class Block {
  readonly overflowX: string = "visible";
  readonly overflowY: string = "visible";
  readonly scrollLeft: number = 0;
  readonly scrollTop: number = 0;
  readonly scrollWidth: number = 500;
  readonly scrollHeight: number = 160;
  readonly clientWidth = 500;
  readonly clientHeight = 160;

  constructor(
    readonly parentElement: Block | null,
    laid: Partial<Block> = {},
  ) {
    Object.assign(this, laid);
  }
}

/** What waits for the next frame. */
let frames: (() => void)[] = [];
/** Runs that many frames. */
const pass = (count: number) => {
  for (let passed = 0; passed < count; passed += 1) for (const then of frames.splice(0)) then();
};

beforeEach(() => {
  frames = [];
  vi.stubGlobal("Element", Block);
  vi.stubGlobal("requestAnimationFrame", (then: () => void) => frames.push(then));
  vi.stubGlobal("getComputedStyle", ({ overflowX, overflowY }: Block) => ({
    overflowX,
    overflowY,
  }));
});
afterEach(() => vi.unstubAllGlobals());

/** A block laid out so, inside a list. */
const inList = (laid: Partial<Block>) => {
  const list = new Block(null, { overflowY: "auto", scrollTop: 400, scrollHeight: 1000 });
  const block = new Block(new Block(list), laid);
  const target = new Block(block);
  const taker = wheelTaker();
  return {
    /** The block stands at `place`, which its scroll tells the page unless it is `untold`. */
    goes: (place: Partial<Block>, untold = false) => {
      Object.assign(block, place);
      if (!untold) taker.scrolled(block as unknown as Element);
    },
    /** Whether a wheel over the block's text is the list's. */
    isLists: ([deltaX, deltaY]: readonly [number, number]) =>
      taker.isLists(
        { target, deltaX, deltaY } as unknown as WheelEvent,
        list as unknown as Element,
      ),
  };
};
const isLists = (laid: Partial<Block>, wheel: readonly [number, number]) =>
  inList(laid).isLists(wheel);

describe("wheelTaker", () => {
  /** Computed as the browser does: a block that scrolls one way is `auto` the other way too. */
  const wide = { overflowX: "auto", overflowY: "auto", scrollWidth: 3000 };
  const tall = { overflowX: "auto", overflowY: "auto", scrollHeight: 3000 };

  it("gives wide code a swipe along it, whatever its rise", () => {
    expect(isLists({ ...wide, scrollLeft: 900 }, [-20, -1])).toBe(false);
    expect(isLists({ ...wide, scrollLeft: 900 }, [-1, -20])).toBe(false);
    expect(isLists(wide, [20, -1])).toBe(false);
  });

  it("gives the list a wheel straight up over wide code", () => {
    expect(isLists({ ...wide, scrollLeft: 900 }, [0, -20])).toBe(true);
  });

  it("gives the list a wheel that wide code has no room left for", () => {
    expect(isLists(wide, [-20, -1])).toBe(true);
    // A fraction of a pixel is no room.
    for (const scrollLeft of [2500, 2499.5]) {
      const code = inList(wide);
      code.goes({ scrollLeft });
      pass(2);
      expect(code.isLists([20, -1])).toBe(true);
    }
  });

  it("gives wide code the wheel that brought it to its edge, heard before its scroll", () => {
    const code = inList(wide);
    code.goes({ scrollLeft: 20 });
    pass(2);
    code.goes({ scrollLeft: 0 }, true);
    expect(code.isLists([-20, -1])).toBe(false);
  });

  it("gives wide code that wheel also when it is heard after the scroll, for two frames", () => {
    const code = inList(wide);
    code.goes({ scrollLeft: 20 });
    pass(2);
    code.goes({ scrollLeft: 0 });
    pass(1);
    expect(code.isLists([-20, -1])).toBe(false);
    pass(1);
    expect(code.isLists([-20, -1])).toBe(true);
  });

  it("gives code its first wheel though it went all the way", () => {
    const code = inList(wide);
    code.goes({ scrollLeft: 2500 }, true);
    expect(code.isLists([3000, -1])).toBe(false);
  });

  it("gives a tall block a wheel up until the block is at its top", () => {
    expect(isLists({ ...tall, scrollTop: 900 }, [0, -20])).toBe(false);
    expect(isLists(tall, [0, -20])).toBe(true);
  });

  it("gives the list a wheel over content that is cut off and does not scroll", () => {
    const cut = { overflowX: "hidden", overflowY: "hidden", scrollWidth: 3000, scrollLeft: 900 };
    expect(isLists(cut, [-20, -1])).toBe(true);
  });
});
