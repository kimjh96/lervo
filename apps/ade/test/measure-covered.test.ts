import { afterEach, describe, expect, it, vi } from "vitest";
import { watchCovered } from "../src/platform/measure/covered";

function hiddenPage() {
  const target = new EventTarget();
  return Object.assign(target, { visibilityState: "hidden" as DocumentVisibilityState });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the covered-window watch", () => {
  it("leaves a scenario that hides the window itself unwatched", () => {
    expect(watchCovered("idle-hidden")).toBeNull();
  });

  it("stops a scenario whose window stays hidden past the while, and not once stopped", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("document", hiddenPage());
    const watch = watchCovered("conversation");
    expect(watch).not.toBeNull();
    const failed = watch?.covered.catch((error: unknown) => (error as Error).message);
    vi.advanceTimersByTime(2000);
    expect(await failed).toMatch(/^measure_window_covered: \d+ ms$/);

    const stopped = watchCovered("conversation");
    const settled = vi.fn();
    void stopped?.covered.catch(settled);
    stopped?.stop();
    vi.advanceTimersByTime(5000);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
  });
});
