// The team kept from the last launch (Lervo ADE agents, "Arrival"): it stands in until the core
// lists it, and each answer is kept for the next launch.
import type { AgentSummary } from "@lervo/session-host-contract";
import { beforeEach, describe, expect, it } from "vitest";

import { bindTeam, restoreTeams, teamShown, useAgentStore } from "../src/features/agents/model";
import { useWorkspaceStore } from "../src/features/workspaces/model";
import { localTeams } from "../src/platform/storage";
import { type ApplicationCommands, RequestFailure, type Teams } from "../src/ports";

const agent = (name: string, origin: "team" | "lervo" = "team"): AgentSummary => ({
  agentId: `agt_${name.toLowerCase()}`,
  displayName: name,
  roleId: "developer",
  roleName: "Developer",
  status: "active",
  origin,
  revision: 1,
});
const team = (projectId: string, ...agents: AgentSummary[]) => ({ projectId, agents, roles: [] });
const names = () => useAgentStore.getState().agents.map((item) => item.displayName);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A part the composition root watches, told by the test. */
function told<Value>(first: Value) {
  let tell: (value: Value) => void = () => undefined;
  return {
    watch: (changed: (value: Value) => void) => {
      tell = changed;
      changed(first);
      return () => undefined;
    },
    tell: (value: Value) => tell(value),
  };
}

/** Binds the team on a core that answers when the test lets it. */
function bound(kept: Teams, projectId: string | null = "prj_1") {
  const saved: Teams[] = [];
  const asked: string[] = [];
  let answer: (listed: Teams[string] | null) => void = () => undefined;
  const commands = {
    run: (_command: string, arguments_: { projectId: string }) => {
      asked.push(arguments_.projectId);
      return new Promise((resolve, reject) => {
        answer = (listed) =>
          listed === null ? reject(new RequestFailure("application_failed")) : resolve(listed);
      });
    },
  } as unknown as ApplicationCommands;
  const teams = { load: () => kept, save: (next: Teams) => void saved.push(next) };
  const advertised = told<readonly string[] | null>(null);
  const project = told<string | null>(projectId);
  restoreTeams(teams);
  const unbind = bindTeam({
    commands,
    teams,
    advertised: advertised.watch,
    project: project.watch,
  });
  return {
    saved,
    asked,
    unbind,
    advertised,
    project,
    answer: async (listed: Teams[string] | null) => {
      answer(listed);
      await settle();
    },
  };
}

const AGENTS = ["agents.list"];

beforeEach(() => {
  useAgentStore.setState(useAgentStore.getInitialState());
  useWorkspaceStore.setState({
    repositories: ["prj_1", "prj_2"].map((projectId) => ({ projectId, name: projectId })),
  });
});

describe("the team kept from the last launch", () => {
  it("shows before the core says what it can do, and asks for nothing yet", async () => {
    const core = bound({ prj_1: team("prj_1", agent("Ada")) });
    await settle();
    expect(names()).toEqual(["Ada"]);
    expect(useAgentStore.getState()).toMatchObject({ cached: true, loaded: false });
    expect(core.asked).toEqual([]);
    core.unbind();
  });

  it("gives way to the core's list, where only what was not kept arrives", async () => {
    const core = bound({ prj_1: team("prj_1", agent("Ada"), agent("Bo")) });
    await settle();
    core.advertised.tell(AGENTS);
    await settle();
    expect(names()).toEqual(["Ada", "Bo"]);
    await core.answer(team("prj_1", agent("Ada"), agent("Cy")));
    expect(names()).toEqual(["Ada", "Cy"]);
    expect(useAgentStore.getState()).toMatchObject({ cached: false, loaded: true });
    expect([...useAgentStore.getState().arrived]).toEqual(["agt_cy"]);
    core.unbind();
  });

  it("stays when the core refuses the list", async () => {
    const core = bound({ prj_1: team("prj_1", agent("Ada")) });
    core.advertised.tell(AGENTS);
    await settle();
    await core.answer(null);
    expect(names()).toEqual(["Ada"]);
    core.unbind();
  });

  it("shows for the project the person switches to, and never for another", async () => {
    const core = bound({ prj_2: team("prj_2", agent("Ada")) });
    await settle();
    expect(teamShown(useAgentStore.getState(), null, "prj_1")).toBe(false);
    core.project.tell("prj_2");
    await settle();
    expect(teamShown(useAgentStore.getState(), null, "prj_2")).toBe(true);
    // Before the core answers, no team stands under a project it does not belong to.
    expect(teamShown(useAgentStore.getState(), null, "prj_1")).toBe(false);
    core.unbind();
  });

  it("does not show for a core that lists no agents", async () => {
    const core = bound({ prj_1: team("prj_1", agent("Ada")) });
    await settle();
    expect(teamShown(useAgentStore.getState(), [], "prj_1")).toBe(false);
    core.unbind();
  });

  it("an empty one is a known team", async () => {
    const core = bound({ prj_1: team("prj_1") });
    await settle();
    expect(teamShown(useAgentStore.getState(), null, "prj_1")).toBe(true);
    core.unbind();
  });
});

describe("asking for the team", () => {
  it("asks once when one load tells the project and the commands, and again on the next load", async () => {
    const core = bound({}, null);
    core.project.tell("prj_1");
    core.advertised.tell(AGENTS);
    await settle();
    expect(core.asked).toEqual(["prj_1"]);
    // A change of the projects that leaves the current one asks nothing.
    core.project.tell("prj_1");
    await settle();
    expect(core.asked).toEqual(["prj_1"]);
    core.advertised.tell([...AGENTS]);
    await settle();
    expect(core.asked).toEqual(["prj_1", "prj_1"]);
    core.unbind();
  });

  it("asks nothing once it is unbound", async () => {
    const core = bound({});
    core.advertised.tell(AGENTS);
    core.unbind();
    await settle();
    expect(core.asked).toEqual([]);
  });
});

describe("keeping the team for the next launch", () => {
  it("keeps every listed project's team, without Lervo's own agents", async () => {
    const core = bound({
      prj_2: team("prj_2", agent("Bo")),
      prj_gone: team("prj_gone", agent("Old")),
    });
    core.advertised.tell(AGENTS);
    await settle();
    await core.answer(team("prj_1", agent("Ada"), agent("Steward", "lervo")));
    expect(core.saved).toEqual([
      { prj_1: team("prj_1", agent("Ada")), prj_2: team("prj_2", agent("Bo")) },
    ]);
    core.unbind();
  });
});

describe("the teams in the webview's storage", () => {
  /** Storage that counts its writes. */
  const memory = () => {
    const values = new Map<string, string>();
    const writes: string[] = [];
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        writes.push(key);
        values.set(key, value);
      },
      removeItem: (key: string) => void values.delete(key),
    } as unknown as Storage;
    return { storage, writes };
  };
  const teams = { prj_1: team("prj_1", agent("Ada")) };

  it("come back at the next launch, and an equal copy is not written again", () => {
    const { storage, writes } = memory();
    localTeams(storage).save(teams);
    expect(localTeams(storage).load()).toEqual(teams);
    localTeams(storage).save({ prj_1: team("prj_1", agent("Ada")) });
    expect(writes).toHaveLength(1);
  });

  it("read nothing from another format, malformed JSON, or an invalid team", () => {
    const { storage } = memory();
    const load = (value: string) => {
      storage.setItem("lervo.teams", value);
      return localTeams(storage).load();
    };
    expect(localTeams(storage).load()).toEqual({});
    expect(load("{")).toEqual({});
    expect(load(JSON.stringify({ format: 2, teams }))).toEqual({});
    expect(load(JSON.stringify({ format: 1, teams: [] }))).toEqual({});
    const broken = team("prj_2", { ...agent("Bo"), displayName: "" });
    expect(load(JSON.stringify({ format: 1, teams: { ...teams, prj_2: broken } }))).toEqual(teams);
    const badMark = team("prj_2", { ...agent("Bo"), mark: { sha256: 7 } } as never);
    expect(load(JSON.stringify({ format: 1, teams: { prj_2: badMark } }))).toEqual({});
  });

  it("drop teams too large to keep, and keep the previous copy when a write is refused", () => {
    const { storage } = memory();
    localTeams(storage).save(teams);
    const refusing = {
      getItem: storage.getItem,
      setItem: () => {
        throw new Error("quota");
      },
    } as unknown as Storage;
    expect(() => localTeams(refusing).save({})).not.toThrow();
    expect(localTeams(storage).load()).toEqual(teams);
    const many = Array.from({ length: 4_000 }, (_, index) => agent(`Agent ${index}`));
    localTeams(storage).save({ prj_1: team("prj_1", ...many) });
    expect(localTeams(storage).load()).toEqual({});
  });
});
