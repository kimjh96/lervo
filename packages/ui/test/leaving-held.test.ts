// What a leaving holds on its element, and gives back when the element comes back (ADE motion,
// rule 3). A restart once held a rising row's transform, and the row stayed low when it came back
// (Bora, pli_65b9760e). In the app today only opacity is given back: a view's arrival moves more,
// but its copy never comes back, a message rises outside such a place, and a workspace row opens
// its space without rising. So no scene fails when another value is kept, and this test does.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { restartLeaving, unmarkLeaving } from "../src/motion/leaving";

/** An element with inline values and a leaving mark, and what it shows while a motion moves it. */
class FakeElement {
  readonly inline = new Map<string, string>();
  readonly attributes = new Set(["data-leaving"]);
  readonly ownerDocument = { defaultView: null };
  readonly style = {
    getPropertyValue: (name: string) => this.inline.get(name) ?? "",
    setProperty: (name: string, value: string) => void this.inline.set(name, value),
    removeProperty: (name: string) => void this.inline.delete(name),
  };
  constructor(readonly onScreen: Readonly<Record<string, string>>) {}
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
}

/** A motion on its way on `target`, which moves the properties of `keyframe`. */
const moving = (target: FakeElement, keyframe: Keyframe) =>
  ({
    currentTime: 80,
    effect: { target, pseudoElement: null, getKeyframes: () => [{ offset: 0, ...keyframe }] },
  }) as unknown as Animation;

const asElement = (fake: FakeElement) => fake as unknown as HTMLElement;

beforeEach(() => {
  vi.stubGlobal("HTMLElement", FakeElement);
  vi.stubGlobal("getComputedStyle", (element: FakeElement) => ({
    getPropertyValue: (name: string) => element.onScreen[name] ?? "",
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a leaving that started again and whose element comes back", () => {
  const onScreen = { opacity: "0.4", transform: "matrix(1, 0, 0, 1, 0, 3.93)" };
  const rise = { opacity: 0, transform: "translateY(4px)" };

  it("held every value its motion moved, and gives each of them back", () => {
    const row = new FakeElement(onScreen);
    restartLeaving(asElement(row), [moving(row, rise)]);
    expect(Object.fromEntries(row.inline)).toEqual(onScreen);

    unmarkLeaving(asElement(row));
    expect(Object.fromEntries(row.inline)).toEqual({});
    expect(row.attributes).toEqual(new Set());
  });

  it("gives back the element's own inline values, however often it started again", () => {
    const row = new FakeElement(onScreen);
    const own = { opacity: "0.6", transform: "translateX(12px)" };
    for (const [name, value] of Object.entries(own)) row.inline.set(name, value);
    restartLeaving(asElement(row), [moving(row, rise)]);
    restartLeaving(asElement(row), [moving(row, rise)]);
    expect(Object.fromEntries(row.inline)).toEqual(onScreen);

    unmarkLeaving(asElement(row));
    expect(Object.fromEntries(row.inline)).toEqual(own);
  });

  it("gives back what it held on a part of the element too", () => {
    const place = new FakeElement({});
    const row = new FakeElement(onScreen);
    restartLeaving(asElement(place), [moving(row, rise)]);
    expect(Object.fromEntries(row.inline)).toEqual(onScreen);

    unmarkLeaving(asElement(place));
    expect(Object.fromEntries(row.inline)).toEqual({});
  });
});
