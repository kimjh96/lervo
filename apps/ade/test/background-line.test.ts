import { describe, expect, it } from "vitest";

import { backgroundLineOf } from "../src/features/conversation/model/background-line";
import { runningForOf } from "../src/features/conversation/model/elapsed";

const task = (id: string, kind: "command" | "subagent" | "monitor" | "other") => ({
  id,
  kind,
  description: `Task ${id}`,
  startedAtMs: 1,
});

describe("work left in the background", () => {
  it("keeps the agents the line names, and leaves working agents to their turns", () => {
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
    expect(
      backgroundLineOf([
        { agentId: "agt_Haru", name: "Haru", working: false, background: undefined },
      ]),
    ).toBeNull();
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
