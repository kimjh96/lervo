import { describe, expect, it } from "vitest";

import { layersOf, moveSpace, spaceStep } from "../src/ui/space";

/** An element whose style and animation the test reads, without a DOM. */
function element() {
  const style = new Map<string, string>();
  const listeners = new Map<string, () => void>();
  const animation = {
    addEventListener: (type: string, listener: () => void) => listeners.set(type, listener),
    cancel: () => listeners.get("cancel")?.(),
  };
  const fake = {
    style: {
      setProperty: (name: string, value: string) => style.set(name, value),
      removeProperty: (name: string) => style.delete(name),
    },
    animate: () => animation,
  };
  return { style, animation, element: fake as unknown as HTMLElement };
}

describe("space motion", () => {
  it("reads a place's shown and leaving layers", () => {
    expect(layersOf("")).toEqual({ current: null, leaving: [] });
    expect(layersOf("old- new+")).toEqual({ current: "new", leaving: ["old"] });
  });

  it("opens an empty place, closes it after its last content, and resizes between contents", () => {
    expect(spaceStep("", "content+")).toBe("open");
    expect(spaceStep("content+", "content-")).toBe("close");
    expect(spaceStep("wait+", "wait- result+")).toBe("resize");
    expect(spaceStep("wait- result+", "result+")).toBe("settle");
  });

  it("resizes when content returns while the old content still leaves", () => {
    expect(spaceStep("content-", "content+")).toBe("resize");
    expect(spaceStep("a-", "a- b+")).toBe("resize");
  });

  it("moves nothing when the shown content only changes its own nodes, or nothing is shown", () => {
    expect(spaceStep("content+", "content+")).toBe("none");
    expect(spaceStep("content-", "")).toBe("none");
    expect(spaceStep("", "")).toBe("none");
  });

  it("clips only the axis that moves, so a working mark's ring stays whole while a place closes", () => {
    for (const [axis, clipped] of [
      ["inline", "overflow-x"],
      ["block", "overflow-y"],
    ] as const) {
      const place = element();
      moveSpace(place.element, { axis, from: 40, to: 0, duration: 200, hold: true });
      expect([...place.style]).toEqual([[clipped, "clip"]]);
      place.animation.cancel();
      expect(place.style.size).toBe(0);
    }
  });
});
