import { createElement, type FunctionComponent } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HireMenuProps } from "../src/features/agents/view/HireMenu/HireMenu";
import type { ParticipantsMenuProps } from "../src/features/agents/view/ParticipantsMenu/ParticipantsMenu";
import type { Adapters, Application, Drafts } from "../src/ports";
import { everyMessage } from "./every-message";

// The start screen's own chunks (pli_a94c365f): the first-run welcome, the removal notes,
// the added project's notice, the sidebar footer's notices, the hire menu, and the participants
// menu. A chunk whose request was cut off must leave a failed state that the place it opens shows,
// never a rejection nobody handles and a place that stays blank.

const FAILED_TEXT = "view_unavailable: Lervo could not load this part of the window.Restart";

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
      { value: onlyApplication() },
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
    vi.doUnmock("../src/features/start/view/FirstRunWelcome/FirstRunWelcome");
    vi.doUnmock("../src/features/start/view/RemovalNotes/RemovalNotes");
    vi.doUnmock("../src/features/agents/view/HireMenu/HireMenu");
    vi.doUnmock("../src/features/agents/view/ParticipantsMenu/ParticipantsMenu");
    vi.doUnmock("../src/features/start/view/AddedHooksNotice/AddedHooksNotice");
    vi.doUnmock("../src/features/connection/view/FooterNotices/FooterNotices");
    vi.doUnmock("../src/features/projects");
    vi.doUnmock("../src/features/workspaces");
    vi.doUnmock("../src/features/workspaces/model/retire");
    vi.doUnmock("react");
    vi.resetModules();
  });

  it("shows the welcome's failure with its code where the welcome would be", async () => {
    cutOff("../src/features/start/view/FirstRunWelcome/FirstRunWelcome");
    const welcome = await import("../src/features/start/view/FirstRunWelcome/LazyFirstRunWelcome");
    welcome.preloadFirstRunWelcome();
    await settle();

    expect(unhandled).toEqual([]);
    expect(await text(welcome.FirstRunWelcome)).toBe(FAILED_TEXT);
  });

  it("settles the welcome when its chunk failed, so the start screen shows the failure", async () => {
    cutOff("../src/features/start/view/FirstRunWelcome/FirstRunWelcome");
    const welcome = await import("../src/features/start/view/FirstRunWelcome/LazyFirstRunWelcome");
    welcome.preloadFirstRunWelcome();
    await settle();

    let settled: boolean | null = null;
    await text(() => {
      settled = welcome.useFirstRunWelcome(false);
      return null;
    });
    expect(settled).toBe(true);
  });

  it("shows the removal notes' failure only while there is something to say", async () => {
    cutOff("../src/features/start/view/RemovalNotes/RemovalNotes");
    // A store's server snapshot is its initial state, so the notes' readers stand in for it:
    // whether there is something to say is all the loader reads.
    const kept = { restore: null as string | null, uncertain: false, failure: null };
    const left = { paths: [] as string[], unread: [] as object[] };
    const unclosed = { failures: [] as object[] };
    vi.doMock("../src/features/workspaces", () => ({
      useLeftFolders: <T>(select: (state: typeof left) => T) => select(left),
      useKeptChanges: <T>(select: (state: typeof kept) => T) => select(kept),
      keptNotice: (state: typeof kept) => (state.restore === null ? null : {}),
      useUnclosed: <T>(select: (state: typeof unclosed) => T) => select(unclosed),
      useWorkspaceStore: <T>(select: (state: { workspaces: [] }) => T) =>
        select({ workspaces: [] }),
      unclosedNotice: (failures: object[]) => failures[0] ?? null,
    }));
    const notes = await import("../src/features/start/view/RemovalNotes/LazyRemovalNotes");
    notes.preloadRemovalNotes();
    await settle();

    expect(unhandled).toEqual([]);
    expect(await text(notes.RemovalNotes)).toBe("");
    kept.restore = "git stash apply kept";
    expect(await text(notes.RemovalNotes)).toBe(FAILED_TEXT);
    kept.restore = null;
    left.unread = [{}];
    expect(await text(notes.RemovalNotes)).toBe(FAILED_TEXT);
    left.unread = [];
    left.paths = ["/work/web-fix"];
    expect(await text(notes.RemovalNotes)).toBe(FAILED_TEXT);
    left.paths = [];
    unclosed.failures = [{}];
    expect(await text(notes.RemovalNotes)).toBe(FAILED_TEXT);
  });

  it("shows the added project's notice's failure only after a project was added", async () => {
    cutOff("../src/features/start/view/AddedHooksNotice/AddedHooksNotice");
    const state = { added: null as object | null };
    vi.doMock("../src/features/projects", () => ({
      useAddedHooks: <T>(select: (from: typeof state) => T) => select(state),
    }));
    const notice = await import("../src/features/start/view/AddedHooksNotice/LazyAddedHooksNotice");
    notice.preloadAddedHooksNotice();
    await settle();

    expect(unhandled).toEqual([]);
    expect(await text(notice.AddedHooksNotice)).toBe("");
    state.added = {};
    expect(await text(notice.AddedHooksNotice)).toBe(FAILED_TEXT);
  });

  it("waits for the line of a start that failed unseen only while one is left", async () => {
    const { FAILED } = await import("../src/features/start/model/held-start");
    const line = await import("../src/features/start/view/FailedStarts/LazyFailedStarts");
    const ready = async (left: string) => {
      const drafts = { read: (key: string) => (key === FAILED ? left : "") } as Drafts;
      let answer: boolean | null = null;
      await text(() => {
        answer = line.useFailedStartsReady(drafts);
        return null;
      });
      return answer;
    };
    expect(await ready("")).toBe(true);
    expect(await ready("1")).toBe(false);
    line.preloadFailedStarts();
    // Waits for the chunk and not for a time, which a busy machine outlasts.
    await vi.dynamicImportSettled();
    expect(await ready("1")).toBe(true);
  });

  it("shows the footer's failure in the notices' place, since no notice can show (pli_2eaeeac4)", async () => {
    cutOff("../src/features/connection/view/FooterNotices/FooterNotices");
    const footer = await import("../src/features/connection/view/FooterNotices/LazyFooterNotices");
    const shown = () => text(() => footer.FooterNotices({ knowledgeEmpty: false, stops: 0 }));
    expect(await shown()).toBe("");
    footer.preloadFooterNotices();
    await settle();

    expect(unhandled).toEqual([]);
    expect(await shown()).toBe(FAILED_TEXT);
  });

  it("removes nothing and says why when the removal's code was cut off", async () => {
    cutOff("../src/features/workspaces/model/retire");
    const { retireWorkspace } = await import("../src/features/workspaces/model/removal-on-demand");
    const touched: string[] = [];
    // Any use of a port would be a step already taken.
    const input = new Proxy({} as Parameters<typeof retireWorkspace>[0], {
      get: (_, key) => touched.push(String(key)),
    });
    await expect(retireWorkspace(input)).rejects.toMatchObject({ code: "view_unavailable" });
    expect(touched).toEqual([]);
    expect(unhandled).toEqual([]);
  });

  it("leaves no rejection behind when the hire menu's chunk was cut off", async () => {
    cutOff("../src/features/agents/view/HireMenu/HireMenu");
    const menu = await import("../src/features/agents/view/HireMenu/LazyHireMenu");
    menu.preloadHireMenu();
    await settle();

    expect(unhandled).toEqual([]);
  });

  it("closes the hire menu and names the failure under the plus when its chunk failed", async () => {
    cutOff("../src/features/agents/view/HireMenu/HireMenu");
    // A static render runs no effects, so this render runs them as it meets them.
    vi.doMock("react", async (actual) => ({
      ...(await actual<typeof import("react")>()),
      useEffect: (effect: () => void) => effect(),
    }));
    const menu = await import("../src/features/agents/view/HireMenu/LazyHireMenu");
    const { useAgentStore } = await import("../src/features/agents/model/store");
    menu.preloadHireMenu();
    await settle();

    const onClose = vi.fn();
    const props = { roles: [], team: [], addsRoles: false, openedByKey: false, onClose };
    expect(await text(() => menu.HireMenu(props as unknown as HireMenuProps))).toBe("");
    expect(onClose).toHaveBeenCalledOnce();
    expect(useAgentStore.getState().failure).toBe("view_unavailable");
  });

  it("closes the participants menu and names the failure when its chunk was cut off", async () => {
    cutOff("../src/features/agents/view/ParticipantsMenu/ParticipantsMenu");
    // A static render runs no effects, so this render runs them as it meets them.
    vi.doMock("react", async (actual) => ({
      ...(await actual<typeof import("react")>()),
      useEffect: (effect: () => void) => effect(),
    }));
    const menu = await import("../src/features/agents/view/ParticipantsMenu/LazyParticipantsMenu");
    const { useAgentStore } = await import("../src/features/agents/model/store");
    menu.preloadParticipantsMenu();
    await settle();

    const onClose = vi.fn();
    const props = { candidates: [], chosen: [], label: "", openedByKey: false, onClose };
    expect(await text(() => menu.ParticipantsMenu(props as unknown as ParticipantsMenuProps))).toBe(
      "",
    );
    expect(onClose).toHaveBeenCalledOnce();
    expect(useAgentStore.getState().failure).toBe("view_unavailable");
    expect(unhandled).toEqual([]);
  });
});
