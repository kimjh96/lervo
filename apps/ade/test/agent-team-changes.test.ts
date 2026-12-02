import type { AgentSummary, HostMessage } from "@lervo/session-host-contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { hireAgent } from "../src/features/agents/model/controller";
import { showProjectAgents } from "../src/features/agents/model/listing";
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
/** A conversation of `projectId` whose sessions are the agents', the first leading. */
const conversation = (workspaceId: string, projectId: string, agents: AgentSummary[]) =>
  ({
    workspaceId,
    projectId,
    sessionId: `ses_${workspaceId}_0`,
    sessions: agents.map((each, index) => ({
      agentId: each.agentId,
      sessionId: `ses_${workspaceId}_${index}`,
      access: "write",
    })),
  }) as unknown as Workspace;

let unbind: () => void = () => undefined;

beforeEach(() => {
  useAgentStore.setState({
    projectId: "prj_lervo",
    asks: 0,
    asked: null,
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

describe("the team of the project the sidebar shows", () => {
  it("lists the project switched to when a turn ends while its list is on the way", async () => {
    // On 2026-12-02 the owner saw "Thinking" with no agent's name, and no working mark, while
    // several agents worked: a turn that ended during a project switch listed the last project's
    // team again, that later ask won, and its team stayed under the next project's conversations.
    const teams: Record<string, AgentSummary[]> = {
      prj_lervo: [agent("Yuna")],
      prj_axli: [agent("Kian")],
    };
    const answers: (() => void)[] = [];
    const asked: string[] = [];
    const commands: ApplicationCommands = {
      run(_command, arguments_ = {}) {
        const projectId = String(arguments_.projectId);
        asked.push(projectId);
        return new Promise((resolve) => {
          answers.push(() => resolve({ projectId, agents: teams[projectId], roles: [] } as never));
        });
      },
    };
    unbind = bindTeamChanges(commands, sessionHost());
    const switched = showProjectAgents(commands, "prj_axli");
    useWorkspaceStore.setState({ statuses: { ses_yuna: "idle" } });
    for (const answer of answers.splice(0)) answer();
    await switched;
    await settle();
    expect(asked).toEqual(["prj_axli", "prj_axli"]);
    expect(useAgentStore.getState().projectId).toBe("prj_axli");
    expect(names()).toEqual(["Kian"]);
  });

  it("lists the project switched to when a hire made before the switch finishes", async () => {
    // A hire, a role change, or a mark change lists its project again once it finishes; asked
    // after a switch, that list became the latest ask and kept the last project's team (Bora,
    // #938).
    const teams: Record<string, AgentSummary[]> = {
      prj_lervo: [agent("Yuna")],
      prj_axli: [agent("Kian")],
    };
    const asked: string[] = [];
    let hired = () => undefined as void;
    const commands: ApplicationCommands = {
      run(command, arguments_ = {}) {
        const projectId = String(arguments_.projectId);
        if (command === "agent.hire")
          return new Promise((resolve) => {
            hired = () => resolve({ agent: agent("Juno") } as never);
          });
        asked.push(projectId);
        return Promise.resolve({ projectId, agents: teams[projectId], roles: [] } as never);
      },
    };
    const hiring = hireAgent(commands, "prj_lervo", "developer");
    await showProjectAgents(commands, "prj_axli");
    hired();
    await hiring;
    expect(asked).toEqual(["prj_axli"]);
    expect(useAgentStore.getState().projectId).toBe("prj_axli");
    expect(names()).toEqual(["Kian"]);

    // Without a switch, the hire's own project lists again.
    const again = hireAgent(commands, "prj_axli", "developer");
    hired();
    await again;
    expect(asked).toEqual(["prj_axli", "prj_axli"]);
  });

  it("lists once more for a working agent the list does not name, and never again for it", async () => {
    const yuna = agent("Yuna");
    const juno = agent("Juno");
    const team = [yuna];
    const { commands, asked } = core(team);
    useWorkspaceStore.setState({
      workspaces: [conversation("wsp_a", "prj_lervo", [yuna, juno])],
      statuses: {},
    });
    unbind = bindTeamChanges(commands, sessionHost());
    useWorkspaceStore.setState({ statuses: { ses_wsp_a_0: "working", ses_wsp_a_1: "working" } });
    await settle();
    expect(asked).toEqual(["prj_lervo"]);

    // A list that still does not name it, as for a retired agent, asks nothing more.
    useWorkspaceStore.setState({ statuses: { ses_wsp_a_0: "working", ses_wsp_a_1: "starting" } });
    useWorkspaceStore.setState({ statuses: { ses_wsp_a_0: "working", ses_wsp_a_1: "working" } });
    await settle();
    expect(asked).toEqual(["prj_lervo"]);
  });

  it("names an agent hired while it already works", async () => {
    const yuna = agent("Yuna");
    const juno = agent("Juno");
    const team = [yuna];
    const { commands } = core(team);
    useWorkspaceStore.setState({
      workspaces: [conversation("wsp_a", "prj_lervo", [yuna, juno])],
      statuses: {},
    });
    unbind = bindTeamChanges(commands, sessionHost());
    team.push(juno);
    useWorkspaceStore.setState({ statuses: { ses_wsp_a_0: "working", ses_wsp_a_1: "working" } });
    await settle();
    expect(names()).toEqual(["Yuna", "Juno"]);
  });

  it("asks nothing for agents working in another project's conversations", async () => {
    const { commands, asked } = core([agent("Yuna")]);
    useWorkspaceStore.setState({
      workspaces: [conversation("wsp_b", "prj_axli", [agent("Kian")])],
      statuses: {},
    });
    unbind = bindTeamChanges(commands, sessionHost());
    useWorkspaceStore.setState({ statuses: { ses_wsp_b_0: "working" } });
    await settle();
    expect(asked).toEqual([]);
  });
});
