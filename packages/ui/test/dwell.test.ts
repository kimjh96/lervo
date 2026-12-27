// When the end of a dwell draws a place again, and when a change takes its place (ADE motion, "The
// six motion rules", 2).
import { act, createElement, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { motion } from "@lervo/design-tokens";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useDwell } from "../src/Presence/dwell";
import { differs, initialPresence, shownLayer, want, whole } from "../src/Presence/presence-layers";

/** What React needs of a page to run a component that draws nothing. */
function emptyPage(): HTMLElement {
  vi.stubGlobal("window", { event: undefined, HTMLIFrameElement: class {} });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const listens = { addEventListener: () => undefined };
  return {
    ...listens,
    nodeType: 1,
    tagName: "DIV",
    ownerDocument: { ...listens, nodeType: 9 },
  } as unknown as HTMLElement;
}

/** A place that shows "Saving" whole from its first commit, and what each of its renders and commits showed. */
async function place() {
  const renders: (string | undefined)[] = [];
  const commits: (string | undefined)[] = [];
  const Place = ({ name }: { name: string }) => {
    const wanted = { key: name, node: name };
    const [state, setState] = useState(() => {
      const first = initialPresence(wanted, false);
      return whole(first, shownLayer(first)!.id);
    });
    const standing = useDwell(state, setState);
    if (differs(state, wanted)) setState(want(standing(state), wanted, false));
    const shown = shownLayer(state)?.key;
    renders.push(shown);
    useLayoutEffect(() => {
      commits.push(shown);
    });
    return null;
  };
  const root = createRoot(emptyPage());
  /** Asks for `name`, and tells what the commits that followed showed. */
  const show = async (name: string) => {
    const before = commits.length;
    await act(async () => root.render(createElement(Place, { name })));
    return commits.slice(before);
  };
  await show("Saving");
  return {
    show,
    /** Lets `ms` pass, and tells what the renders meanwhile showed. */
    pass: async (ms: number) => {
      const before = renders.length;
      await act(async () => vi.advanceTimersByTime(ms));
      return renders.slice(before);
    },
    shown: () => renders.at(-1),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("draws nothing at the end of a dwell that no change waits for", async () => {
  const { pass } = await place();
  expect(await pass(motion.dwellMs * 2)).toEqual([]);
});

it("shows the change that waits at the end of the dwell, and not before", async () => {
  const { show, pass, shown } = await place();
  await pass(motion.dwellMs / 2);
  await show("Saved");
  expect(shown()).toBe("Saving");
  expect(await pass(motion.dwellMs / 2 - 1)).toEqual([]);
  expect((await pass(1)).at(-1)).toBe("Saved");
});

it("shows a change that comes after the dwell in the commit that asks for it", async () => {
  const { show, pass } = await place();
  await pass(motion.dwellMs);
  expect(await show("Saved")).toEqual(["Saved"]);
});
