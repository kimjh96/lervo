// When the end of a dwell draws a place again, and when a change takes its place (ADE motion, "The
// six motion rules", 2).
import { act, createElement, Fragment, useLayoutEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { motion } from "@lervo/design-tokens";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useDwell } from "../src/Presence/dwell";
import {
  differs,
  initialPresence,
  type PresenceState,
  shownLayer,
  showsNothing,
  want,
  whole,
} from "../src/presence-layers/presence-layers";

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
  let change: (next: (state: PresenceState) => PresenceState) => void = () => undefined;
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
    useLayoutEffect(() => {
      change = setState;
    }, []);
    return null;
  };
  /** Rendered after the place and before its commit, it lets `ms` pass between the two. */
  const Between = ({ ms }: { ms: number }) => {
    if (ms > 0) vi.advanceTimersByTime(ms);
    return null;
  };
  const root = createRoot(emptyPage());
  /** Asks for `name`, and tells what the commits that followed showed; `ms` pass before the first. */
  const show = async (name: string, ms = 0) => {
    const before = commits.length;
    const asked = [createElement(Place, { name }), createElement(Between, { ms })];
    await act(async () => root.render(createElement(Fragment, null, ...asked)));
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
    /** The shown content goes blank and then says something again, so it dwells anew. */
    blankOnce: async () => {
      for (const empty of [true, false])
        await act(async () => change((state) => showsNothing(state, shownLayer(state)!.id, empty)));
    },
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

it("shows a change whose dwell ends between the render that asks for it and its commit", async () => {
  const { show, pass, shown } = await place();
  await pass(motion.dwellMs - 1);
  await show("Saved", 1);
  expect(shown()).toBe("Saved");
});

it("times a second dwell of the same content in full", async () => {
  const { show, pass, shown, blankOnce } = await place();
  await pass(motion.dwellMs);
  await blankOnce();
  await show("Saved");
  expect(shown()).toBe("Saving");
  await pass(motion.dwellMs - 1);
  expect(shown()).toBe("Saving");
  await pass(1);
  expect(shown()).toBe("Saved");
});
