// Until the first lists arrive, the sidebar names what it waits for where they and their failure
// appear, instead of showing nothing (ADE design patterns, "Waiting"; pli_25a59aa4: a core busy
// with another window's turn summaries left a new window blank for 52 s).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { WorkspaceList } from "../src/features/workspaces";
import { awaitsFirstLists } from "../src/features/workspaces/model/decisions";
import { everyMessage } from "./every-message";

const before = { loaded: false, cached: false, listFailure: null };

describe("the sidebar's wait for the first lists", () => {
  it("waits while connected and the core has sent no lists, none are kept, and none failed", () => {
    expect(awaitsFirstLists(before, true)).toBe(true);
    expect(awaitsFirstLists({ ...before, loaded: true }, true)).toBe(false);
    expect(awaitsFirstLists({ ...before, cached: true }, true)).toBe(false);
    expect(awaitsFirstLists({ ...before, listFailure: "application_timeout" }, true)).toBe(false);
  });

  it("leaves the wait to the footer until the session host is connected", () => {
    // The footer then says "Connecting to Lervo", or why Lervo could not start, with its code.
    expect(awaitsFirstLists(before, false)).toBe(false);
  });

  it("holds the wait's line in the sidebar before the lists, with its words from the catalog", () => {
    // Server rendering reads the store's initial state, before any list arrived. The wait holds
    // its line with role "status" and fades its words in once the wait passes.
    const waits = (connected: boolean) =>
      renderToStaticMarkup(
        createElement(
          IntlProvider,
          { locale: "en", messages: everyMessage },
          createElement(WorkspaceList, { projectId: null, connected, newWorkShown: true }),
        ),
      ).match(/role="status"/gu)?.length ?? 0;
    expect(waits(true)).toBe(1);
    expect(waits(false)).toBe(0);
    expect(everyMessage["workspaces.opening"]).toBeDefined();
  });
});
