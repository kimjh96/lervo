// Whether an agent works is one decision (owner, 2026-12-29; pli_c11f48b5): the agent list, a
// conversation's row, and the status line answer alike for every kind of work.
import { describe, expect, it } from "vitest";

import { agentState, rowWorkingAgents } from "../src/features/agents/model/decisions";
import {
  dueAt,
  type LiveSessions,
  agentsARestartStops,
  tasksOf,
  waitsOf,
  type WorkState,
  workState,
} from "../src/features/workspaces/model";

const KINDS = ["command", "subagent", "monitor", "other"] as const;
const task = (kind: (typeof KINDS)[number]) => ({
  id: `task_${kind}`,
  kind,
  description: `A ${kind}`,
  startedAtMs: 1,
});
const wait = (on: "run" | "time" | "landed") => ({
  itemId: `pli_${on}`,
  title: `Wait on ${on}`,
  on,
  since: "2026-12-29T09:00:00.000Z",
  until: "2026-12-29T11:24:00.000Z",
});

type Session = Parameters<typeof workState>[0];
const session = (waits?: ReturnType<typeof wait>[]) =>
  ({ agentId: "agt_eren", sessionId: "s1", access: "write", waits }) as Session;
const live = (status: string, tasks: ReturnType<typeof task>[] = []) =>
  ({ statuses: { s1: status }, backgrounds: { s1: { tasks } } }) as unknown as LiveSessions;

/** What each place shows of the one session: the agent list, its row, and the line's judgment. */
function places(shown: Session, state: LiveSessions) {
  const workspace = {
    workspaceId: "wsp_1",
    agentId: "agt_eren",
    sessionId: "s1",
    sessions: [shown],
  } as unknown as Parameters<typeof rowWorkingAgents>[0];
  return {
    list: agentState("agt_eren", [workspace], state),
    row: rowWorkingAgents(workspace, [], state).length > 0,
    line: workState(shown, state),
  };
}
const all = (state: WorkState | null) => ({ list: state, row: state === "working", line: state });

describe("whether an agent works", () => {
  it.each(KINDS)("works while a %s runs after its turn, in every place", (kind) => {
    expect(places(session(), live("idle", [task(kind)]))).toEqual(all("working"));
  });

  it("works while a command it handed Lervo runs", () => {
    expect(places(session([wait("run")]), live("idle"))).toEqual(all("working"));
    expect(tasksOf(session([wait("run")]), undefined)).toEqual([
      {
        id: "pli_run",
        kind: "command",
        description: "Wait on run",
        startedAtMs: Date.parse("2026-12-29T09:00:00.000Z"),
      },
    ]);
  });

  it("only waits for a time or a merge, and is at rest with nothing", () => {
    expect(places(session([wait("time")]), live("idle"))).toEqual(all("waiting"));
    expect(places(session([wait("landed")]), live("idle"))).toEqual(all("waiting"));
    expect(places(session([]), live("idle"))).toEqual(all(null));
    // A core from before waits says none.
    expect(places(session(), live("idle"))).toEqual(all(null));
    expect(waitsOf(session([wait("run"), wait("time")])).map((each) => each.on)).toEqual(["time"]);
  });

  it("puts the owner first, then work, then a wait", () => {
    const everything = session([wait("run"), wait("time")]);
    expect(places(everything, live("needs_user", [task("command")]))).toEqual(all("needsYou"));
    expect(places(everything, live("working"))).toEqual(all("working"));
    expect(places(session([wait("time")]), live("idle", [task("other")]))).toEqual(all("working"));
  });

  it("counts for a restart what ends with a session, and no command handed to Lervo", () => {
    type Listed = Parameters<typeof agentsARestartStops>[0];
    const stops = (shown: Session, state: LiveSessions) =>
      agentsARestartStops(
        [{ workspaceId: "wsp_1", sessions: [shown] }] as unknown as Listed,
        state,
      );
    for (const kind of KINDS) expect(stops(session(), live("idle", [task(kind)]))).toBe(1);
    expect(stops(session(), live("working", [task("command")]))).toBe(1);
    expect(stops(session([wait("run"), wait("time")]), live("idle"))).toBe(0);
    // An agent at work in two conversations is one agent.
    const twice = ["s1", "s2"].map((sessionId) => ({
      workspaceId: `wsp_${sessionId}`,
      sessions: [{ ...session(), sessionId }],
    }));
    const both = { statuses: { s1: "working", s2: "working" }, backgrounds: {} } as LiveSessions;
    expect(agentsARestartStops(twice as unknown as Listed, both)).toBe(1);
  });

  it("reads a wait as due a minute past its time", () => {
    expect(dueAt(wait("time"))).toBe(Date.parse("2026-12-29T11:25:00.000Z"));
  });
});
