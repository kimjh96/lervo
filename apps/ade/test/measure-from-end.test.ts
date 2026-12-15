import { afterEach, describe, expect, it, vi } from "vitest";

import { fromEndOf } from "../src/platform/measure/reading";

/** A log whose list is translated by `translate`, scrolled to `scrollTop`. */
function log(translate: string, scrollTop: number): HTMLElement {
  vi.stubGlobal("getComputedStyle", () => ({ translate }));
  return { firstElementChild: {}, scrollTop } as unknown as HTMLElement;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fromEndOf", () => {
  it("counts from zero when the list is not drawn past its end", () => {
    expect(fromEndOf(log("none", -120))).toBe(120);
    expect(fromEndOf(log("none", 0))).toBe(0);
  });

  it("counts from the end the list is drawn past, not from zero", () => {
    expect(fromEndOf(log("0px 40px", 12))).toBe(28);
    expect(fromEndOf(log("0px 40px", -8))).toBe(48);
  });

  it("stands at the end once the scroll reaches the list drawn past it", () => {
    expect(fromEndOf(log("0px 40px", 40))).toBe(0);
  });
});
