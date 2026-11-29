import type { AgentSummary } from "@lervo/session-host-contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { useAgentStore } from "../src/features/agents/model/store";
import { bindTeamChanges } from "../src/features/agents/model/team-changes";
import { useWorkspaceStore } from "../src/features/workspaces/model/store";
import type { Workspace } from "../src/features/workspaces/model/types";
import type { ApplicationCommands } from "../src/ports";

const agent = (displayName: string): AgentSummary => ({
  agentId: `agt_${displayName.toLowerCase().padEnd(24, "0").slice(0, 24)}`,
  displayName,
  roleId: "developer",
  roleName: "Developer",
  status: "active",
  origin: "team",
  revision: 1,
});

/** A core whose team is whatever `team` holds when it is asked. */
function core(team: AgentSummary[]) {
  const asked: string[] = [];
  const commands: ApplicationCommands = {
    async run(_command, arguments_ = {}) {
      const projectId = String(arguments_.projectId);
      asked.push(projectId);
      return { projectId, agents: [...team], roles: [] } as never;
    },
  };
  return { commands, asked };
}

const names = () => useAgentStore.getState().agents.map((item) => item.displayName);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const workspace = (workspaceId: string, participants?: string[]) =>
  ({
    workspaceId,
    ...(participants === undefined ? {} : { participants }),
  }) as unknown as Workspace;

let unbind: () => void = () => undefined;

beforeEach(() => {
  useAgentStore.setState({
    projectId: "prj_lervo",
    asks: 0,
    agents: [agent("Yuna")],
    loaded: true,
    failure: null,
  });
  useWorkspaceStore.setState({
    loaded: true,
    workspaces: [workspace("wsp_a")],
    advertisedCommands: ["agents.list"],
    statuses: { ses_yuna: "working" },
  });
});

afterEach(() => unbind());

describe("the team after an agent changes it", () => {
  it("shows an agent hired from a session once that session's turn ends", async () => {
    // On 2026-11-29 Yuna hired Juno with `lervo agent hire`; the owner saw Juno only after
    // switching projects and back.
    const team = [agent("Yuna")];
    const { commands, asked } = core(team);
    unbind = bindTeamChanges(commands);
    team.push(agent("Juno"));
    useWorkspaceStore.setState({ statuses: { ses_yuna: "idle" } });
    await settle();
    expect(asked).toEqual(["prj_lervo"]);
    expect(names()).toEqual(["Yuna", "Juno"]);
  });

  it("lists again when the conversations' list changes, and not for a status that only works", async () => {
    const { commands, asked } = core([agent("Yuna")]);
    unbind = bindTeamChanges(commands);
    useWorkspaceStore.setState({ statuses: { ses_yuna: "working", ses_juno: "starting" } });
    await settle();
    expect(asked).toEqual([]);
    useWorkspaceStore.setState({ workspaces: [workspace("wsp_a"), workspace("wsp_b")] });
    await settle();
    expect(asked).toEqual(["prj_lervo"]);
  });

  it("lists nothing for a reload with the same people, and once for a new participant", async () => {
    // Every reload of the list is a new array; before 2026-11-29 each one reloaded the team too.
    const { commands, asked } = core([agent("Yuna")]);
    unbind = bindTeamChanges(commands);
    useWorkspaceStore.setState({ workspaces: [workspace("wsp_a")] });
    useWorkspaceStore.setState({ workspaces: [workspace("wsp_a")] });
    await settle();
    expect(asked).toEqual([]);
    useWorkspaceStore.setState({ workspaces: [workspace("wsp_a", ["agt_juno"])] });
    useWorkspaceStore.setState({ workspaces: [workspace("wsp_a", ["agt_juno"])] });
    await settle();
    expect(asked).toEqual(["prj_lervo"]);
  });

  it("lists nothing when the list only reorders the same conversations", async () => {
    useWorkspaceStore.setState({ workspaces: [workspace("wsp_a"), workspace("wsp_b")] });
    const { commands, asked } = core([agent("Yuna")]);
    unbind = bindTeamChanges(commands);
    useWorkspaceStore.setState({ workspaces: [workspace("wsp_b"), workspace("wsp_a")] });
    await settle();
    expect(asked).toEqual([]);
  });

  it("asks nothing of a core without agents, or before a project's team shows", async () => {
    const { commands, asked } = core([agent("Yuna")]);
    unbind = bindTeamChanges(commands);
    useWorkspaceStore.setState({ advertisedCommands: [], statuses: {} });
    useAgentStore.setState({ projectId: null });
    useWorkspaceStore.setState({ advertisedCommands: ["agents.list"], statuses: {} });
    await settle();
    expect(asked).toEqual([]);
  });
});
