import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { wheelIsLists } from "../src/features/conversation/view/wheel-taker";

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

beforeEach(() => {
  vi.stubGlobal("Element", Block);
  vi.stubGlobal("getComputedStyle", ({ overflowX, overflowY }: Block) => ({
    overflowX,
    overflowY,
  }));
});
afterEach(() => vi.unstubAllGlobals());

/** Whether a wheel over the text of a block laid out so, inside a list, is the list's. */
const isLists = (block: Partial<Block>, [deltaX, deltaY]: readonly [number, number]) => {
  const list = new Block(null, { overflowY: "auto", scrollTop: 400, scrollHeight: 1000 });
  const target = new Block(new Block(new Block(list), block));
  return wheelIsLists(
    { target, deltaX, deltaY } as unknown as WheelEvent,
    list as unknown as Element,
  );
};

describe("wheelIsLists", () => {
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
    expect(isLists({ ...wide, scrollLeft: 2500 }, [20, -1])).toBe(true);
    // A fraction of a pixel is no room.
    expect(isLists({ ...wide, scrollLeft: 2499.5 }, [20, -1])).toBe(true);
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
