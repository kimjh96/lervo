import { describe, expect, it, vi } from "vitest";

import { cancelStarted } from "../src/features/conversation/view/Clauses/started-animations";

/** An element stand-in: only whether it is still shown matters here. */
const element = (isConnected = true) => ({ isConnected }) as unknown as Element;

/** An animation stand-in on `target`, recording its cancel. */
const animation = (target: Element | null) =>
  ({ effect: { target }, cancel: vi.fn() }) as unknown as Animation & { cancel: () => void };

describe("cancelStarted", () => {
  const inside = element();
  const outside = element();
  const root = { contains: (node: Node | null) => node === inside };

  it("cancels and forgets what the line started inside the place", () => {
    const run = animation(inside);
    const started = new Set<Animation>([run]);
    cancelStarted(started, root);
    expect(run.cancel).toHaveBeenCalledOnce();
    expect(started.size).toBe(0);
  });

  it("keeps what the line started in another place that is still shown", () => {
    const run = animation(outside);
    const started = new Set<Animation>([run]);
    cancelStarted(started, root);
    expect(run.cancel).not.toHaveBeenCalled();
    expect([...started]).toEqual([run]);
  });

  it("cancels and forgets what runs on an element no longer shown, or on none", () => {
    const gone = animation(element(false));
    const bare = animation(null);
    const started = new Set<Animation>([gone, bare]);
    cancelStarted(started, root);
    expect(gone.cancel).toHaveBeenCalledOnce();
    expect(bare.cancel).toHaveBeenCalledOnce();
    expect(started.size).toBe(0);
  });
});
