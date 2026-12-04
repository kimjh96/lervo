import { describe, expect, it } from "vitest";

import { followScroll } from "../src/ui/scroll-follow";

/** A popover hanging from text at `top`, in a window 600 px high. */
function followed(top: number) {
  const seen = { top, hung: 0, closed: 0, gone: false };
  const target = new EventTarget();
  const stop = followScroll(target, {
    box: () => (seen.gone ? null : { top: seen.top, bottom: seen.top + 20 }),
    height: () => 600,
    hang: () => (seen.hung += 1),
    close: () => (seen.closed += 1),
  });
  return { seen, target, stop };
}

const key = (name: string) => Object.assign(new Event("keydown"), { key: name });

describe("a popover that hangs from text, as the view scrolls", () => {
  it("moves with its text while the conversation follows a streaming answer (pli_feb23033)", () => {
    const { seen, target } = followed(300);
    seen.top = 240;
    target.dispatchEvent(new Event("scroll"));
    expect(seen).toMatchObject({ hung: 1, closed: 0 });
  });

  it("closes once its text has scrolled out of the window, or is gone", () => {
    const { seen, target } = followed(10);
    seen.top = -20;
    target.dispatchEvent(new Event("scroll"));
    expect(seen).toMatchObject({ hung: 0, closed: 1 });
    seen.top = 100;
    seen.gone = true;
    target.dispatchEvent(new Event("scroll"));
    expect(seen.closed).toBe(2);
  });

  it("closes when the person scrolls, by wheel, touch, or a scrolling key", () => {
    const { seen, target } = followed(300);
    for (const event of [new Event("wheel"), new Event("touchmove"), key("PageDown")])
      target.dispatchEvent(event);
    expect(seen.closed).toBe(3);
    // Keys that do not scroll, such as Space on the name, leave it open.
    target.dispatchEvent(key(" "));
    target.dispatchEvent(key("a"));
    expect(seen.closed).toBe(3);
  });

  it("stops following once closed", () => {
    const { seen, target, stop } = followed(300);
    stop();
    target.dispatchEvent(new Event("scroll"));
    target.dispatchEvent(new Event("wheel"));
    expect(seen).toMatchObject({ hung: 0, closed: 0 });
  });
});
