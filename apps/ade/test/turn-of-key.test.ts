import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { turnOfKey } from "../src/features/conversation/view/conversation-list/turn-of-key";
import { commandModifier } from "../src/platform/keyboard";

const COMMAND = commandModifier === "command" ? { metaKey: true } : { ctrlKey: true };
const NO_MODIFIER = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };

/** An element of the page, which knows only its tag and how much of it shows. */
class Part {
  readonly clientHeight = 160;
  constructor(
    readonly parentElement: Part | null,
    readonly tag = "div",
    readonly overflowY = "visible",
    readonly scrollHeight = 160,
    readonly scrollTop = 0,
  ) {}
  contains(other: Part) {
    for (let at: Part | null = other; at !== null; at = at.parentElement)
      if (at === this) return true;
    return false;
  }
  matches(selector: string) {
    return selector.split(", ").includes(this.tag);
  }
}

beforeEach(() => {
  vi.stubGlobal("Element", Part);
  vi.stubGlobal("getComputedStyle", ({ overflowY }: Part) => ({ overflowY }));
});
afterEach(() => vi.unstubAllGlobals());

const list = new Part(null, "div", "auto", 1_000);

/** Which way `key`, pressed at `target`, turns the list: down, up, or null for not at all. */
const way = (key: string, modifiers = {}, target = list, defaultPrevented = false) => {
  const event = { target, key, defaultPrevented, ...NO_MODIFIER, ...modifiers };
  const turn = turnOfKey(event as unknown as KeyboardEvent, list as unknown as Element);
  if (turn === null) return null;
  expect(turn.deltaX).toBe(0);
  return turn.deltaY > 0 ? "down" : "up";
};

it("tells the keys that scroll up and down", () => {
  for (const key of ["ArrowUp", "PageUp", "Home"]) expect(way(key)).toBe("up");
  for (const key of ["ArrowDown", "PageDown", "End", " "]) expect(way(key)).toBe("down");
  expect(way(" ", { shiftKey: true })).toBe("up");
  expect(way("ArrowUp", COMMAND)).toBe("up");
  expect(way("ArrowDown", COMMAND)).toBe("down");
  expect(way("ArrowUp", { altKey: true })).toBe("up");
});

it("tells nothing of a key that scrolls nothing", () => {
  expect(way("a")).toBeNull();
  expect(way("ArrowUp", { shiftKey: true })).toBeNull();
  expect(way("PageUp", COMMAND)).toBeNull();
  expect(way(" ", COMMAND)).toBeNull();
  expect(way("Home", { altKey: true })).toBeNull();
});

it("leaves a key to a field, and to what has taken it", () => {
  for (const tag of ["input", "textarea", "select", "[contenteditable]"])
    expect(way("PageUp", {}, new Part(list, tag))).toBeNull();
  expect(way("PageUp", {}, list, true)).toBeNull();
});

it("tells nothing of a key pressed outside the list", () => {
  expect(way("PageUp", {}, new Part(null))).toBeNull();
});

it("leaves Space to what it presses, and no other key", () => {
  for (const tag of ["button", "summary"]) {
    const pressed = new Part(new Part(list), tag);
    expect(way(" ", { shiftKey: true }, pressed)).toBeNull();
    expect(way("PageUp", {}, pressed)).toBe("up");
  }
  expect(way(" ", { shiftKey: true }, new Part(list, "a"))).toBe("up");
});

it("leaves a key to a block around the focus that is taller than it shows", () => {
  expect(way("PageUp", {}, new Part(new Part(list, "div", "auto", 900)))).toBeNull();
  expect(way("PageUp", {}, new Part(new Part(list, "div", "scroll", 900)))).toBeNull();
  expect(way("PageUp", {}, new Part(new Part(list, "div", "hidden", 900)))).toBe("up");
  expect(way("PageUp", {}, new Part(new Part(list, "div", "auto")))).toBe("up");
});

it("hands Space and Home on from a block with no room left that way", () => {
  const block = (scrollTop: number) => new Part(list, "div", "auto", 900, scrollTop);
  expect(way("Home", {}, block(0))).toBe("up");
  expect(way(" ", { shiftKey: true }, block(0))).toBe("up");
  expect(way(" ", {}, block(0))).toBeNull();
  expect(way("Home", {}, block(400))).toBeNull();
  expect(way(" ", { shiftKey: true }, block(400))).toBeNull();
  expect(way(" ", {}, block(740))).toBe("down");
});
