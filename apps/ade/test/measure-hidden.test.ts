import { afterEach, describe, expect, it, vi } from "vitest";
import { watchHidden } from "../src/platform/measure/hidden";

function hiddenPage() {
  const target = new EventTarget();
  return Object.assign(target, { visibilityState: "hidden" as DocumentVisibilityState });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the hidden-window watch", () => {
  it("leaves a scenario that hides the window itself unwatched", () => {
    expect(watchHidden("idle-hidden")).toBeNull();
  });

  it("keeps a scenario running while its window shows again within the while", async () => {
    vi.useFakeTimers();
    const page = hiddenPage();
    vi.stubGlobal("document", page);
    const watch = watchHidden("conversation");
    const settled = vi.fn();
    void watch?.hidden.catch(settled);
    vi.advanceTimersByTime(1999);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();

    // Shown before the while ends, as a window the shell opened hidden: the count starts over.
    page.visibilityState = "visible";
    page.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(5000);
    page.visibilityState = "hidden";
    page.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(1999);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    await Promise.resolve();
    expect(settled).toHaveBeenCalledOnce();
  });

  it("stops a scenario whose window stays hidden past the while, and not once stopped", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("document", hiddenPage());
    const watch = watchHidden("conversation");
    expect(watch).not.toBeNull();
    const failed = watch?.hidden.catch((error: unknown) => (error as Error).message);
    vi.advanceTimersByTime(2000);
    expect(await failed).toMatch(/^measure_window_hidden: \d+ ms$/);

    const stopped = watchHidden("conversation");
    const settled = vi.fn();
    void stopped?.hidden.catch(settled);
    stopped?.stop();
    vi.advanceTimersByTime(5000);
    await Promise.resolve();
    expect(settled).not.toHaveBeenCalled();
  });
});
