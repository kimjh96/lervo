import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { IntlProvider } from "react-intl";
import { describe, expect, it } from "vitest";

import { backgroundLineOf, groupedNames } from "../src/features/conversation/model/background-line";
import { runningForOf } from "../src/features/conversation/model/elapsed";
import { BackgroundWork } from "../src/features/conversation/view/BackgroundWork";
import { everyMessage } from "./every-message";

const task = (id: string, kind: "command" | "subagent" | "monitor" | "other") => ({
  id,
  kind,
  description: `Task ${id}`,
  startedAtMs: 1,
});

describe("work left in the background", () => {
  it("counts each kind over the agents the line names, and leaves working agents to their turns", () => {
    const line = backgroundLineOf([
      {
        agentId: "agt_Kian",
        name: "Kian",
        working: true,
        background: { tasks: [task("k1", "command")] },
      },
      {
        agentId: "agt_Haru",
        name: "Haru",
        working: false,
        background: { tasks: [task("h1", "command"), task("h2", "subagent")] },
      },
      {
        agentId: "agt_x",
        name: null,
        working: false,
        background: { tasks: [task("x1", "monitor")] },
      },
      {
        name: "Iris",
        working: false,
        background: { tasks: [task("i1", "monitor")], unconfirmed: true },
      },
      { agentId: "agt_Noa", name: "Noa", working: false, background: { tasks: [] } },
    ]);
    expect(line?.agents.map((agent) => [agent.name, agent.unconfirmed])).toEqual([
      ["Haru", false],
      ["Iris", true],
    ]);
    expect(line?.counts).toEqual([
      { kind: "command", count: 1 },
      { kind: "subagent", count: 1 },
      { kind: "monitor", count: 1 },
    ]);
    expect(
      backgroundLineOf([
        { agentId: "agt_Haru", name: "Haru", working: false, background: undefined },
      ]),
    ).toBeNull();
  });

  it("groups names as marks do: three, then two and how many more", () => {
    expect(groupedNames(["A", "B", "C"])).toEqual({ shown: ["A", "B", "C"], more: 0 });
    expect(groupedNames(["A", "B", "C", "D"])).toEqual({ shown: ["A", "B"], more: 2 });
  });

  it("reads as who, then how many tasks of each kind, after the turns or alone", () => {
    const line = backgroundLineOf([
      {
        agentId: "agt_Haru",
        name: "Haru",
        working: false,
        background: {
          tasks: [task("h1", "command"), task("h2", "subagent"), task("h3", "subagent")],
        },
      },
    ]);
    const render = (afterTurns: boolean, form: "full" | "names" | "count") =>
      renderToStaticMarkup(
        createElement(
          IntlProvider,
          { locale: "en", messages: everyMessage },
          createElement(BackgroundWork, {
            line: line!,
            afterTurns,
            form,
            open: false,
            onToggle: () => undefined,
          }),
        ),
      ).replace(/<[^>]+>/gu, "");
    expect(render(false, "full")).toBe("Haru · In background: 1 command, 2 subagents");
    expect(render(true, "full")).toBe("·Haru · In background: 1 command, 2 subagents");
    expect(render(false, "names")).toBe("Haru · In background");
    expect(render(false, "count")).toBe("1 in background");
  });
});

describe("how long work has run, in the opened lists", () => {
  it("reads to the minute, so a list that moves on every 30 seconds never lags by seconds", () => {
    expect(runningForOf(0)).toEqual({ shape: "under", hours: 0, minutes: 0 });
    expect(runningForOf(59_999)).toEqual({ shape: "under", hours: 0, minutes: 0 });
    expect(runningForOf(12 * 60_000 + 40_000)).toEqual({ shape: "m", hours: 0, minutes: 12 });
    expect(runningForOf(60 * 60_000)).toEqual({ shape: "h", hours: 1, minutes: 0 });
    expect(runningForOf(65 * 60_000)).toEqual({ shape: "hm", hours: 1, minutes: 5 });
  });
});
