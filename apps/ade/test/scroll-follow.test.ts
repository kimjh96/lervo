import { describe, expect, it } from "vitest";

import { personScrolled, scrollsByKey } from "../src/features/conversation/view/follow-latest";
import { followScroll, PERSON_SCROLLED } from "../src/ui/scroll-follow";

/** A popover hanging from text that can be seen until `seen.shown` says otherwise. */
function followed() {
  const seen = { shown: true, hung: 0, closed: 0 };
  const target = new EventTarget();
  const stop = followScroll(target, {
    shown: () => seen.shown,
    hang: () => (seen.hung += 1),
    close: () => (seen.closed += 1),
  });
  return { seen, target, stop };
}

const key = (name: string) => Object.assign(new Event("keydown"), { key: name });

describe("a popover that hangs from text, as the view scrolls (pli_feb23033)", () => {
  it("moves with its text while the conversation follows a streaming answer", () => {
    const { seen, target } = followed();
    target.dispatchEvent(new Event("scroll"));
    target.dispatchEvent(new Event("scroll"));
    expect(seen).toMatchObject({ hung: 2, closed: 0 });
  });

  it("closes once its text cannot be seen, such as under the header or the reply card", () => {
    const { seen, target } = followed();
    seen.shown = false;
    target.dispatchEvent(new Event("scroll"));
    expect(seen).toMatchObject({ hung: 0, closed: 1 });
  });

  it("closes on a scroll the person made, however they made it", () => {
    const { seen, target } = followed();
    target.dispatchEvent(new Event(PERSON_SCROLLED));
    expect(seen.closed).toBe(1);
  });

  it("never closes on a key alone, such as an arrow that moves the reply card's caret", () => {
    const { seen, target } = followed();
    for (const name of ["ArrowUp", "ArrowDown", " ", "PageDown"]) target.dispatchEvent(key(name));
    target.dispatchEvent(new Event("wheel"));
    expect(seen.closed).toBe(0);
  });

  it("stops following once closed", () => {
    const { seen, target, stop } = followed();
    stop();
    target.dispatchEvent(new Event("scroll"));
    target.dispatchEvent(new Event(PERSON_SCROLLED));
    expect(seen).toMatchObject({ hung: 0, closed: 0 });
  });
});

describe("which of the conversation's scrolls the person made", () => {
  it("counts a drag of the scroll bar, which no key or wheel comes with", () => {
    expect(personScrolled({ own: false, dragging: true, sinceInputMs: Infinity })).toBe(true);
  });

  it("counts a scroll just after a wheel or a scrolling key, Space and Shift+Space too", () => {
    expect(personScrolled({ own: false, dragging: false, sinceInputMs: 50 })).toBe(true);
    // Shift+Space reports the same key as Space.
    expect([" ", "PageDown", "PageUp", "ArrowDown", "Home", "End"].every(scrollsByKey)).toBe(true);
    expect(scrollsByKey("a")).toBe(false);
  });

  it("never counts the view's own scroll, as it follows the newest text", () => {
    expect(personScrolled({ own: true, dragging: true, sinceInputMs: 0 })).toBe(false);
    expect(personScrolled({ own: false, dragging: false, sinceInputMs: 1_000 })).toBe(false);
  });
});
