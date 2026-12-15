import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readerInput } from "../src/features/conversation/view/reader-input";

// The frames the browser would render, run by the test at the times it names.
let frames: ((time: number) => void)[] = [];
const render = (time: number) => {
  const due = frames;
  frames = [];
  for (const callback of due) callback(time);
};

const wheelAt = (element: EventTarget, time: number) => {
  const event = new Event("wheel");
  Object.defineProperty(event, "timeStamp", { value: time });
  element.dispatchEvent(event);
};

describe("whether the reader still scrolls the list", () => {
  beforeEach(() => {
    frames = [];
    vi.stubGlobal("requestAnimationFrame", (callback: (time: number) => void) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    vi.stubGlobal("addEventListener", () => undefined);
    vi.stubGlobal("removeEventListener", () => undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("counts no scroll as the reader's before any input", () => {
    const input = readerInput(new EventTarget() as HTMLElement);
    expect(input.recent()).toBe(false);
    input.stop();
  });

  it("counts a wheel as the reader's scroll until a frame renders past its moment", () => {
    const element = new EventTarget() as HTMLElement;
    const input = readerInput(element);
    wheelAt(element, 1000);
    render(1016);
    expect(input.recent()).toBe(true);
    render(1290);
    expect(input.recent()).toBe(true);
    render(1306);
    expect(input.recent()).toBe(false);
    input.stop();
  });

  it("still counts the reader's scroll when a busy page rendered no frame past its moment", () => {
    const element = new EventTarget() as HTMLElement;
    const input = readerInput(element);
    wheelAt(element, 1000);
    // The page runs 450 ms without a frame, so the browser has not reported where the wheel moved
    // the reader, however long ago it came.
    expect(input.recent()).toBe(true);
    render(1456);
    expect(input.recent()).toBe(false);
    input.stop();
  });

  it("counts from the reader's latest input while frames still render", () => {
    const element = new EventTarget() as HTMLElement;
    const input = readerInput(element);
    wheelAt(element, 1000);
    render(1200);
    wheelAt(element, 1250);
    render(1316);
    expect(input.recent()).toBe(true);
    render(1560);
    expect(input.recent()).toBe(false);
    input.stop();
  });
});
