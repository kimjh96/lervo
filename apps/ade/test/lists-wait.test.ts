// Until the sidebar's rows can show together, it names what it waits for where they and their
// failure appear, instead of showing nothing (ADE motion, "Launch"; pli_25a59aa4: a core busy with
// another window's turn summaries left a new window blank for 52 s).
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { listHold } from "../src/app/Frame/list-hold";
import { ListsWait } from "../src/features/workspaces";
import { everyMessage } from "./every-message";

const AGENTS = ["agents.list"];
const before = {
  connection: "connected",
  loaded: false,
  cached: false,
  listFailure: null,
  projectId: null,
  advertised: null,
  teamShown: false,
} as const;
const kept = { ...before, cached: true, projectId: "prj_1" } as const;
const listed = { ...before, loaded: true, projectId: "prj_1", advertised: AGENTS } as const;

describe("what the sidebar's rows wait for before they first show", () => {
  it("is the first lists, until the core sends them or kept ones name a project", () => {
    expect(listHold(before)).toBe("lists");
    expect(listHold({ ...before, connection: "connecting" })).toBe("lists");
    // Kept lists without a project do not say whether this is the first run.
    expect(listHold({ ...before, cached: true })).toBe("lists");
    expect(listHold({ ...listed, projectId: null })).toBeNull();
  });

  it("is the team, until it is known", () => {
    expect(listHold(kept)).toBe("team");
    expect(listHold(listed)).toBe("team");
    expect(listHold({ ...kept, teamShown: true })).toBeNull();
    expect(listHold({ ...listed, teamShown: true })).toBeNull();
  });

  it("is nothing for a core that lists no agents", () => {
    expect(listHold({ ...listed, advertised: [] })).toBeNull();
  });

  it("is nothing once the lists failed or the session host is unavailable", () => {
    expect(listHold({ ...before, listFailure: "application_timeout" })).toBeNull();
    expect(listHold({ ...kept, listFailure: "application_timeout" })).toBeNull();
    expect(listHold({ ...before, connection: "unavailable" })).toBeNull();
    expect(listHold({ ...kept, connection: "unavailable" })).toBeNull();
  });
});

describe("the line that names the wait", () => {
  it("holds its place with its words from the catalog while the rows wait", () => {
    // The line has role "status" and fades its words in once the wait passes.
    const waits = (waiting: boolean) =>
      renderToStaticMarkup(
        createElement(
          IntlProvider,
          { locale: "en", messages: everyMessage },
          createElement(ListsWait, { waiting }),
        ),
      ).match(/role="status"/gu)?.length ?? 0;
    expect(waits(true)).toBe(1);
    expect(waits(false)).toBe(0);
    expect(everyMessage["workspaces.opening"]).toBeDefined();
  });
});
