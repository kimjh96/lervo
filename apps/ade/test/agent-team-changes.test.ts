import type { AgentSummary, HostMessage } from "@lervo/session-host-contract";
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

/** A session host whose messages the test sends by hand. */
function sessionHost() {
  const listeners = new Set<(message: HostMessage) => void>();
  return {
    onMessage(listener: (message: HostMessage) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    emit(message: HostMessage) {
      for (const listener of listeners) listener(message);
    },
    /** The notice that a project's agents changed outside the app, or every project's. */
    agentsChanged(projectId?: string) {
      this.emit({
        kind: "notice",
        code: "lists_changed",
        parameters: { list: "agents", ...(projectId === undefined ? {} : { projectId }) },
      });
    },
  };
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
    unbind = bindTeamChanges(commands, sessionHost());
    team.push(agent("Juno"));
    useWorkspaceStore.setState({ statuses: { ses_yuna: "idle" } });
    await settle();
    expect(asked).toEqual(["prj_lervo"]);
    expect(names()).toEqual(["Yuna", "Juno"]);
  });

  it("lists again when the conversations' list changes, and not for a status that only works", async () => {
    const { commands, asked } = core([agent("Yuna")]);
    unbind = bindTeamChanges(commands, sessionHost());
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
    unbind = bindTeamChanges(commands, sessionHost());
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
    unbind = bindTeamChanges(commands, sessionHost());
    useWorkspaceStore.setState({ workspaces: [workspace("wsp_b"), workspace("wsp_a")] });
    await settle();
    expect(asked).toEqual([]);
  });

  it("asks nothing of a core without agents, or before a project's team shows", async () => {
    const { commands, asked } = core([agent("Yuna")]);
    unbind = bindTeamChanges(commands, sessionHost());
    useWorkspaceStore.setState({ advertisedCommands: [], statuses: {} });
    useAgentStore.setState({ projectId: null });
    useWorkspaceStore.setState({ advertisedCommands: ["agents.list"], statuses: {} });
    await settle();
    expect(asked).toEqual([]);
  });
});

describe("the team after the CLI changes it", () => {
  it("shows an agent hired with the CLI at once, as an arrival", async () => {
    const team = [agent("Yuna")];
    const { commands, asked } = core(team);
    const host = sessionHost();
    unbind = bindTeamChanges(commands, host);
    team.push(agent("Juno"));
    host.agentsChanged("prj_lervo");
    await settle();
    expect(asked).toEqual(["prj_lervo"]);
    expect(names()).toEqual(["Yuna", "Juno"]);
    expect([...useAgentStore.getState().arrived]).toEqual([agent("Juno").agentId]);

    // Retiring an agent, as `lervo agent retire` does, takes its row away.
    team.splice(0, 1);
    host.agentsChanged("prj_lervo");
    await settle();
    expect(names()).toEqual(["Juno"]);
  });

  it("lists again when every project's agents may have changed, and not for another project", async () => {
    const { commands, asked } = core([agent("Yuna")]);
    const host = sessionHost();
    unbind = bindTeamChanges(commands, host);
    host.agentsChanged("prj_other");
    host.emit({ kind: "notice", code: "lists_changed", parameters: { list: "workspaces" } });
    await settle();
    expect(asked).toEqual([]);
    // The core started watching, so what it answered before may be stale.
    host.agentsChanged();
    await settle();
    expect(asked).toEqual(["prj_lervo"]);
  });

  it("lists twice for a burst of changes, never once per change", async () => {
    const { commands, asked } = core([agent("Yuna")]);
    const host = sessionHost();
    unbind = bindTeamChanges(commands, host);
    for (let change = 0; change < 50; change += 1) host.agentsChanged("prj_lervo");
    await settle();
    await settle();
    expect(asked).toEqual(["prj_lervo", "prj_lervo"]);
  });

  it("asks nothing of a core without agents, before a team shows, or once unbound", async () => {
    const { commands, asked } = core([agent("Yuna")]);
    const host = sessionHost();
    unbind = bindTeamChanges(commands, host);
    useWorkspaceStore.setState({ advertisedCommands: [] });
    host.agentsChanged("prj_lervo");
    useWorkspaceStore.setState({ advertisedCommands: ["agents.list"] });
    useAgentStore.setState({ projectId: null });
    host.agentsChanged();
    useAgentStore.setState({ projectId: "prj_lervo" });
    unbind();
    host.agentsChanged("prj_lervo");
    await settle();
    expect(asked).toEqual([]);
  });
});
