import { motion } from "@lervo/design-tokens";
import { afterEach, describe, expect, it, vi } from "vitest";

import { changeStrength, type Strength, STRENGTH } from "../src/motion/strength-change";

/** What a mark's stylesheet draws at each strength; a breath is read wherever it stands. */
const drawn = { breathing: 1, whole: 1, faint: 0.4, none: 0 };

/** A mark whose opacity is its strength's, or `shown` while something moves it. */
function mark(first: Strength | null) {
  const steps: string[] = [];
  let strength = first;
  let shown: number | null = null;
  const element = {
    getAttribute: () => strength,
    setAttribute: (_name: string, next: Strength) => {
      steps.push(`set ${next}`);
      strength = next;
      shown = null;
    },
    animate: vi.fn(() => ({ cancel: () => steps.push("cancel") })),
  };
  vi.stubGlobal("getComputedStyle", (_element: unknown, pseudo?: string) => {
    const opacity = shown ?? (strength === null ? 0 : drawn[strength]);
    steps.push(`read ${opacity}${pseudo ?? ""}`);
    return { opacity: String(opacity) };
  });
  return {
    element: element as unknown as HTMLElement,
    animate: element.animate,
    steps,
    moveTo: (opacity: number) => (shown = opacity),
  };
}

/** What the OS asks for. */
const reduced = (matches: boolean) => vi.stubGlobal("matchMedia", () => ({ matches }));

afterEach(() => vi.unstubAllGlobals());

describe("a mark's change of strength", () => {
  it("fades from the strength on screen, read before the breath comes off", () => {
    reduced(false);
    const dot = mark("breathing");
    dot.moveTo(0.63);
    changeStrength({ element: dot.element }, "faint", motion.changeMs, null);
    expect(dot.steps).toEqual(["read 0.63", "set faint", "read 0.4"]);
    expect(dot.animate).toHaveBeenCalledWith(
      [{ opacity: 0.63 }, { opacity: 0.4 }],
      expect.objectContaining({
        id: STRENGTH,
        duration: motion.changeMs,
        easing: motion.fadeEasing,
      }),
    );
  });

  it("turns from where the last fade stands, and ends that fade only once it is read", () => {
    reduced(false);
    const ring = mark("whole");
    const at = { element: ring.element, pseudoElement: "::after" };
    const first = changeStrength(at, "none", motion.leaveMs, null);
    ring.moveTo(0.3);
    ring.steps.length = 0;
    changeStrength(at, "breathing", motion.enterMs, first);
    expect(ring.steps).toEqual(["read 0.3::after", "cancel", "set breathing", "read 1::after"]);
    expect(ring.animate).toHaveBeenLastCalledWith(
      [{ opacity: 0.3 }, { opacity: 1 }],
      expect.objectContaining({ duration: motion.enterMs, pseudoElement: "::after" }),
    );
  });

  it("stands at once when it first shows, and under reduced motion", () => {
    reduced(false);
    const first = mark(null);
    expect(changeStrength({ element: first.element }, "breathing", motion.enterMs, null)).toBe(
      null,
    );
    expect(first.steps).toEqual(["set breathing"]);
    reduced(true);
    const still = mark("breathing");
    still.moveTo(0.63);
    changeStrength({ element: still.element }, "faint", motion.changeMs, null);
    expect(still.steps).toEqual(["read 0.63", "set faint"]);
    expect([first.animate, still.animate].map((each) => each.mock.calls.length)).toEqual([0, 0]);
  });

  it("leaves the fade it runs alone when the strength is the same", () => {
    reduced(false);
    const dot = mark("faint");
    const running = { cancel: vi.fn() } as unknown as Animation;
    expect(changeStrength({ element: dot.element }, "faint", motion.changeMs, running)).toBe(
      running,
    );
    expect(dot.steps).toEqual([]);
  });
});
