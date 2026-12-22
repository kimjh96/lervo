import { describe, expect, it } from "vitest";

import { fromEndOf, fromStart } from "../src/platform/measure/reading";

/** A log `scrollHeight` tall in all, `clientHeight` tall in view, scrolled to `scrollTop`. */
function log(scrollHeight: number, clientHeight: number, scrollTop: number): HTMLElement {
  return { scrollHeight, clientHeight, scrollTop } as unknown as HTMLElement;
}

describe("fromEndOf", () => {
  it("stands at the end once the scroll reaches the bottom of its range", () => {
    expect(fromEndOf(log(1000, 400, 600))).toBe(0);
  });

  it("counts how far above the bottom of its range the log stands", () => {
    expect(fromEndOf(log(1000, 400, 480))).toBe(120);
    expect(fromEndOf(log(1000, 400, 0))).toBe(600);
  });

  it("counts a bounce past the end as below it, so a read down stops there", () => {
    expect(fromEndOf(log(1000, 400, 612))).toBe(-12);
  });
});

describe("fromStart", () => {
  it("counts from scroll zero, where the list starts", () => {
    expect(fromStart(log(1000, 400, 0))).toBe(0);
    expect(fromStart(log(1000, 400, 480))).toBe(480);
  });
});
