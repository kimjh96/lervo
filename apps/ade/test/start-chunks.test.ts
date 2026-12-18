import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Adapters, Application } from "../src/ports";
import { everyMessage } from "./every-message";

// The start screen's own chunks (pli_a94c365f): the first-run welcome, the kept-changes notice,
// and the hire menu. A chunk whose request was cut off must leave a failed state that the place
// it opens shows, never a rejection nobody handles and a place that stays blank.

const FAILED_TEXT = "Lervo could not load this part of the window (view_unavailable).Restart";

/** Adapters that hold only an application whose restart never answers, as a relaunch. */
function onlyApplication(): Adapters {
  const application = { restart: () => new Promise(() => undefined) } as unknown as Application;
  return new Proxy({} as Adapters, {
    get: (_, key) => (key === "application" ? application : undefined),
  });
}

/**
 * The text `view` renders, under the providers of the module graph it was imported with: a reset
 * graph has its own adapters' context, which the statically imported one would not reach.
 */
async function text(view: FunctionComponent): Promise<string> {
  const { AdaptersProvider } = await import("../src/ports");
  const html = renderToStaticMarkup(
    createElement(
      AdaptersProvider,
      { adapters: onlyApplication() },
      createElement(IntlProvider, { locale: "en", messages: everyMessage }, createElement(view)),
    ),
  );
  return html.replace(/<[^>]+>/gu, "");
}

/** Cuts off the request for `path`'s module, as a failed fetch of its chunk does. */
function cutOff(path: string): void {
  vi.doMock(path, () => {
    throw new Error("Failed to fetch dynamically imported module");
  });
}

/** Lets the cut-off import settle. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a start screen chunk whose request was cut off (pli_a94c365f)", () => {
  const unhandled: unknown[] = [];
  const keep = (reason: unknown) => unhandled.push(reason);
  beforeEach(() => {
    vi.resetModules();
    unhandled.length = 0;
    process.on("unhandledRejection", keep);
  });
  afterEach(() => {
    process.off("unhandledRejection", keep);
    vi.doUnmock("../src/features/start/view/FirstRunWelcome");
    vi.doUnmock("../src/features/start/view/KeptChangesNotice");
    vi.doUnmock("../src/features/agents/view/HireMenu");
    vi.doUnmock("../src/features/workspaces");
    vi.resetModules();
  });

  it("shows the welcome's failure with its code where the welcome would be", async () => {
    cutOff("../src/features/start/view/FirstRunWelcome");
    const welcome = await import("../src/features/start/view/LazyFirstRunWelcome");
    welcome.preloadFirstRunWelcome();
    await settle();

    expect(unhandled).toEqual([]);
    expect(await text(welcome.FirstRunWelcome)).toBe(FAILED_TEXT);
  });

  it("shows the kept-changes notice's failure only while there is something to say", async () => {
    cutOff("../src/features/start/view/KeptChangesNotice");
    // The store's server snapshot is its initial state, so the notice's two readers stand in for
    // it: whether there is something to say is all the loader reads.
    const kept = { restore: null as string | null, uncertain: false, failure: null };
    vi.doMock("../src/features/workspaces", () => ({
      useKeptChanges: <T>(select: (state: typeof kept) => T) => select(kept),
      keptNotice: (state: typeof kept) => (state.restore === null ? null : {}),
    }));
    const notice = await import("../src/features/start/view/LazyKeptChangesNotice");
    notice.preloadKeptChangesNotice();
    await settle();

    expect(unhandled).toEqual([]);
    expect(await text(notice.KeptChangesNotice)).toBe("");
    kept.restore = "git stash apply kept";
    expect(await text(notice.KeptChangesNotice)).toBe(FAILED_TEXT);
  });

  it("leaves no rejection behind when the hire menu's chunk was cut off", async () => {
    cutOff("../src/features/agents/view/HireMenu");
    const menu = await import("../src/features/agents/view/LazyHireMenu");
    menu.preloadHireMenu();
    await settle();

    expect(unhandled).toEqual([]);
  });
});
