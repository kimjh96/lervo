import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import { useJumpToLatest } from "../src/features/conversation/view/Conversation/jump-to-latest";
import { commandModifier } from "../src/platform/keyboard";
import { emptyPage } from "./empty-page";

afterEach(() => vi.unstubAllGlobals());

const COMMAND = commandModifier === "command" ? { metaKey: true } : { ctrlKey: true };
const NO_MODIFIER = { metaKey: false, ctrlKey: false, altKey: false, shiftKey: false };

/** Presses `key` in a conversation, and tells how often it jumped and whether WebKit was held back. */
async function press(key: string, modifiers = {}, taken = false) {
  const scroller = new EventTarget();
  const showLatest = () => Promise.resolve(true);
  const letIn = vi.fn();
  // The lines that wait go in with the jump that shows the end, so they are let in before it.
  const follow = vi.fn((_read: unknown) =>
    expect(letIn).toHaveBeenCalledTimes(follow.mock.calls.length),
  );
  const Log = () => {
    useJumpToLatest({ current: scroller as HTMLElement }, 0, showLatest, follow, letIn);
    return null;
  };
  const root = createRoot(emptyPage());
  await act(async () => root.render(createElement(Log)));
  const event = new Event("keydown", { cancelable: true });
  Object.assign(event, NO_MODIFIER, { key }, modifiers);
  if (taken) event.preventDefault();
  scroller.dispatchEvent(event);
  await act(async () => root.unmount());
  for (const [read] of follow.mock.calls) expect(read).toBe(showLatest);
  expect(letIn).toHaveBeenCalledTimes(follow.mock.calls.length);
  return { jumps: follow.mock.calls.length, prevented: event.defaultPrevented };
}

it("makes the jump itself on the keys that go to the end", async () => {
  expect(await press("End")).toEqual({ jumps: 1, prevented: true });
  expect(await press("ArrowDown", COMMAND)).toEqual({ jumps: 1, prevented: true });
});

it("leaves every other key to WebKit", async () => {
  expect(await press("ArrowDown")).toEqual({ jumps: 0, prevented: false });
  expect(await press("Home")).toEqual({ jumps: 0, prevented: false });
  expect(await press("End", { shiftKey: true })).toEqual({ jumps: 0, prevented: false });
  expect(await press("ArrowDown", { ...COMMAND, shiftKey: true })).toEqual({
    jumps: 0,
    prevented: false,
  });
});

it("leaves a key something in the conversation has taken", async () => {
  expect(await press("End", {}, true)).toEqual({ jumps: 0, prevented: true });
});
