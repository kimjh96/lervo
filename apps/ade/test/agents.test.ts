import type { AgentSummary, ApplicationResults } from "@lervo/session-host-contract";
import { createIntl } from "react-intl";
import { beforeEach, describe, expect, it } from "vitest";

import { hireAgent } from "../src/features/agents/model/controller";
import { showProjectAgents } from "../src/features/agents/model/listing";
import {
  agentState,
  agentWait,
  rowMarks,
  rowWorkingAgents,
  workingAgents,
  chosenParticipants,
  defaultParticipants,
  toggleParticipant,
  managesAgents,
  productOwnerRole,
  teamAgents,
} from "../src/features/agents/model/decisions";
import { useAgentStore } from "../src/features/agents/model/store";
import { roleSummary } from "../src/features/agents/view/HireMenu/role-summary";
import { needsOwner, agentsARestartStops } from "../src/features/workspaces/model";
import { type ApplicationCommands, RequestFailure } from "../src/ports";

type Live = Parameters<typeof agentState>[2];
type Listed = Parameters<typeof agentState>[1][number];

/** What the session host said of each session, with nothing running beside a turn. */
const live = (statuses: Record<string, string>): Live =>
  ({ statuses, backgrounds: {} }) as unknown as Live;

const agent = (displayName: string, origin: "team" | "lervo"): AgentSummary => ({
  agentId: `agt_${displayName.toLowerCase().padEnd(24, "0").slice(0, 24)}`,
  displayName,
  roleId: "developer",
  roleName: "Developer",
  status: "active",
  origin,
  revision: 1,
});

const roles: ApplicationResults["agents.list"]["roles"] = [
  {
    roleId: "developer",
    name: "Developer",
    description: "Builds and fixes. Within its paths.",
    source: "built_in",
  },
  {
    roleId: "product-owner",
    name: "Product Owner",
    description: "Owns the product.",
    source: "repository",
  },
];

/** A core whose `agents.list` answers per project from `lists`, recording every command it ran. */
function core(lists: Record<string, AgentSummary[]>, hired?: AgentSummary) {
  const ran: string[] = [];
  const commands: ApplicationCommands = {
    async run(command, arguments_ = {}) {
      ran.push(`${command}:${String(arguments_.projectId)}`);
      if (command === "agents.list")
        return {
          projectId: arguments_.projectId,
          agents: lists[String(arguments_.projectId)] ?? [],
          roles,
        } as never;
      if (command === "agent.hire" && hired !== undefined) {
        lists[String(arguments_.projectId)] = [
          ...(lists[String(arguments_.projectId)] ?? []),
          hired,
        ];
        return { projectId: arguments_.projectId, agent: hired } as never;
      }
      throw new RequestFailure("role_not_found");
    },
  };
  return { commands, ran };
}

beforeEach(() => {
  useAgentStore.setState({
    projectId: null,
    asks: 0,
    agents: [],
    roles: [],
    loaded: false,
    failure: null,
  });
});

describe("the sidebar's agents", () => {
  it("keeps the team apart from Lervo's agents and reads roles as one line", () => {
    const agents = [agent("Elio", "team"), agent("Steward", "lervo"), agent("Ciel", "team")];
    expect(teamAgents(agents).map((item) => item.displayName)).toEqual(["Elio", "Ciel"]);
    expect(productOwnerRole(roles)?.name).toBe("Product Owner");
    const intl = createIntl({ locale: "en" });
    const summary = (description: string) => roleSummary(intl, "project-role", description);
    expect(summary("Builds and fixes. Within its paths.")).toBe("Builds and fixes.");
    expect(summary("No period here")).toBe("No period here");
    expect(managesAgents(["agents.list"])).toBe(true);
    expect(managesAgents(["project.rename"])).toBe(false);
    expect(managesAgents(null)).toBe(false);
  });

  it("shows the selected project's agents and drops a list that arrives after a switch", async () => {
    const { commands } = core({ prj_a: [agent("Elio", "team")], prj_b: [agent("Ciel", "team")] });
    // The person switches to prj_b before prj_a's list arrives.
    await Promise.all([showProjectAgents(commands, "prj_a"), showProjectAgents(commands, "prj_b")]);
    expect(useAgentStore.getState()).toMatchObject({ projectId: "prj_b", loaded: true });
    expect(useAgentStore.getState().agents.map((item) => item.displayName)).toEqual(["Ciel"]);
    // Another project's first list has no arrivals.
    expect(useAgentStore.getState().arrived.size).toBe(0);
  });

  it("hires by role and lists again, and records a refused hire's code", async () => {
    const { commands, ran } = core({ prj_a: [] }, agent("Elio", "team"));
    await showProjectAgents(commands, "prj_a");
    await hireAgent(commands, "prj_a", "product-owner");
    expect(ran).toEqual(["agents.list:prj_a", "agent.hire:prj_a", "agents.list:prj_a"]);
    expect(useAgentStore.getState().agents.map((item) => item.displayName)).toEqual(["Elio"]);
    // The hired agent arrives; an agent of the first list never does.
    expect([...useAgentStore.getState().arrived]).toEqual([agent("Elio", "team").agentId]);

    const refusing = core({ prj_a: [] });
    await hireAgent(refusing.commands, "prj_a", "astronaut");
    expect(useAgentStore.getState().failure).toBe("role_not_found");
  });

  it("chooses default participants, toggles them, and reads each agent's activity", () => {
    const elio = { ...agent("Elio", "team"), roleId: "product-owner" };
    const ciel = agent("Ciel", "team");
    expect(defaultParticipants([ciel, elio])).toEqual([elio.agentId]);
    // A team without a Product Owner is offered one that Lervo hires (ADR-0646).
    expect(defaultParticipants([ciel])).toEqual(["hire:product-owner"]);
    expect(defaultParticipants([])).toEqual(["hire:product-owner"]);
    // A choice made in another project never reaches this project's start.
    expect(chosenParticipants([ciel.agentId], [ciel, elio])).toEqual([ciel.agentId]);
    expect(chosenParticipants(["agt_elsewhere"], [ciel, elio])).toEqual([elio.agentId]);
    expect(chosenParticipants(["agt_elsewhere", ciel.agentId], [ciel, elio])).toEqual([
      ciel.agentId,
    ]);
    expect(chosenParticipants(undefined, [ciel])).toEqual(["hire:product-owner"]);
    // The proposed hire stands only where the team has no Product Owner.
    expect(chosenParticipants(["hire:product-owner"], [ciel])).toEqual(["hire:product-owner"]);
    expect(chosenParticipants(["hire:product-owner"], [ciel, elio])).toEqual([elio.agentId]);
    expect(toggleParticipant([elio.agentId], ciel.agentId)).toEqual([elio.agentId, ciel.agentId]);
    expect(toggleParticipant([elio.agentId, ciel.agentId], elio.agentId)).toEqual([ciel.agentId]);
    // The last participant stays.
    expect(toggleParticipant([ciel.agentId], ciel.agentId)).toEqual([ciel.agentId]);
    const workspace = (sessionId: string, agentId: string) =>
      ({ workspaceId: `wsp_${sessionId}`, sessionId, agentId }) as unknown as Listed;
    const workspaces = [workspace("s1", ciel.agentId), workspace("s2", ciel.agentId)];
    const state = (agentId: string, shown: Listed[], statuses: Record<string, string>) =>
      agentState(agentId, shown, live(statuses));
    expect(state(ciel.agentId, workspaces, { s1: "working", s2: "idle" })).toBe("working");
    expect(state(ciel.agentId, workspaces, { s1: "working", s2: "needs_user" })).toBe("needsYou");
    expect(state(elio.agentId, workspaces, { s1: "working" })).toBeNull();
    // An agent that joined a conversation shows the work of its own session there.
    const room = {
      ...workspace("s3", ciel.agentId),
      sessions: [
        { agentId: ciel.agentId, sessionId: "s3", access: "write" },
        { agentId: elio.agentId, sessionId: "s4", access: "read" },
      ],
    } as Listed;
    expect(state(elio.agentId, [room], { s3: "idle", s4: "working" })).toBe("working");
    expect(state(ciel.agentId, [room], { s3: "idle", s4: "working" })).toBeNull();
    expect(needsOwner(room, { s3: "idle", s4: "working" })).toBe(false);
    expect(needsOwner(room, { s3: "working", s4: "needs_user" })).toBe(true);
    // A restart of the session host stops the work of the listed sessions only, one waiting for
    // the owner's answer included; a status the list no longer names counts nothing (Orin, #1027).
    const statuses = { s3: "working", s4: "needs_user", gone: "working" } as const;
    expect(agentsARestartStops([room], live(statuses))).toBe(2);
    expect(agentsARestartStops([room], live({ s3: "starting", s4: "working" }))).toBe(2);
    const rested = live({ s3: "idle", s4: "ended", gone: "working" });
    expect(agentsARestartStops([room], rested)).toBe(0);
    expect(agentsARestartStops([], live(statuses))).toBe(0);
  });
});

describe("mentions in a conversation's text", () => {
  it("sets apart exactly the team agents the core would deliver to", async () => {
    const { mentionParts } = await import("../src/features/agents/model/mentions");
    const team = [
      { agentId: "agt_arin", displayName: "Arin" },
      { agentId: "agt_writer", displayName: "Arin-92AE" },
    ];
    expect(mentionParts("@arin, ask @Arin-92AE and mail ops@Arin.dev", team)).toEqual([
      { agentId: "agt_arin", name: "@arin" },
      ", ask ",
      { agentId: "agt_writer", name: "@Arin-92AE" },
      " and mail ops@Arin.dev",
    ]);
    expect(mentionParts("no mention here", team)).toEqual(["no mention here"]);
    // A Korean particle written onto the name ends it, as in the core (pli_43a481c4).
    expect(mentionParts("@Arin의 결과를 @Arin-92AE에게", team)).toEqual([
      { agentId: "agt_arin", name: "@Arin" },
      "의 결과를 ",
      { agentId: "agt_writer", name: "@Arin-92AE" },
      "에게",
    ]);
    // A combining mark belongs to the letter before it, as in the core.
    expect(mentionParts("@Arin\u0301 here", team)).toEqual(["@Arin\u0301 here"]);
  });
});

describe("the agents working in a conversation (2026-11-29)", () => {
  it("names each working agent once, the lead first", () => {
    const workspace = {
      workspaceId: "wsp_1",
      agentId: "agt_lead",
      sessionId: "s1",
      sessions: [
        { agentId: "agt_lead", sessionId: "s1", access: "write" },
        { agentId: "agt_haru", sessionId: "s2", access: "write" },
        { agentId: "agt_iris", sessionId: "s3", access: "write" },
      ],
    } as unknown as Parameters<typeof workingAgents>[0];
    const statuses = live({ s1: "working", s2: "idle", s3: "working" });
    expect(workingAgents(workspace, statuses)).toEqual(["agt_lead", "agt_iris"]);
  });

  it("keeps a folded parent's work and the work under it on its row (owner, 2026-12-02)", () => {
    const conversation = (workspaceId: string, sessions: [string, string][]) =>
      ({
        workspaceId,
        agentId: sessions[0]![0],
        sessionId: sessions[0]![1],
        sessions: sessions.map(([agentId, sessionId]) => ({ agentId, sessionId, access: "write" })),
      }) as unknown as Parameters<typeof workingAgents>[0];
    const parent = conversation("wsp_main", [["agt_yuna", "s1"]]);
    const sub = conversation("wsp_sub", [
      ["agt_eren", "s2"],
      ["agt_yuna", "s3"],
    ]);
    const statuses = live({ s1: "working", s2: "working", s3: "working" });
    // Folded: the parent's own agent first, then those under it, each once.
    expect(rowWorkingAgents(parent, [sub], statuses)).toEqual(["agt_yuna", "agt_eren"]);
    // Unfolded: the sub-conversation's own row shows its work, so the parent shows only its own.
    expect(rowWorkingAgents(parent, [], statuses)).toEqual(["agt_yuna"]);
    // Only the main conversation works: folding its sub-conversations keeps its ring.
    const idleSub = live({ s1: "working", s2: "idle", s3: "idle" });
    expect(rowWorkingAgents(parent, [sub], idleSub)).toEqual(["agt_yuna"]);
  });

  it("waits for the earliest of what it handed Lervo, across its conversations", () => {
    const wait = (itemId: string, on: string, until: string) => ({
      itemId,
      title: itemId,
      on,
      until,
    });
    const room = (sessionId: string, waits: object[]) =>
      ({
        workspaceId: `wsp_${sessionId}`,
        agentId: "agt_eren",
        sessionId,
        sessions: [{ agentId: "agt_eren", sessionId, access: "write", waits }],
      }) as unknown as Listed;
    const rooms = [
      room("s1", [wait("pli_late", "time", "2026-12-29T18:50:00Z")]),
      room("s2", [
        wait("pli_run", "run", "2026-12-29T10:00:00Z"),
        wait("pli_soon", "landed", "2026-12-29T11:24:00Z"),
      ]),
    ];
    // The command is work, never a wait.
    expect(agentWait("agt_eren", rooms)?.itemId).toBe("pli_soon");
    expect(agentWait("agt_yuna", rooms)).toBeNull();
  });
});

describe("a row's group of marks (mockup ade-dot-and-overflow, option C, 2026-12-07)", () => {
  const crowd = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"].map((id) => ({
    agentId: `agt_${id}`,
  }));
  const ids = (agents: readonly { agentId: string }[]) => agents.map((agent) => agent.agentId);

  it("takes at most three places, the last one counting itself and every agent past it", () => {
    const shown = [1, 2, 3, 4, 5, 6, 12].map((size) => {
      const marks = rowMarks(ids(crowd.slice(0, size)), crowd);
      return [size, marks.placed.length, marks.count, marks.named.length];
    });
    expect(shown).toEqual([
      [1, 1, 0, 1],
      [2, 2, 0, 2],
      [3, 3, 0, 3],
      [4, 3, 2, 4],
      [5, 3, 3, 5],
      [6, 3, 4, 6],
      [12, 3, 10, 12],
    ]);
  });

  it("counts only the agents the team lists", () => {
    const marks = rowMarks(["agt_a", "agt_gone", "agt_b", "agt_c"], crowd);
    expect(ids(marks.named)).toEqual(["agt_a", "agt_b", "agt_c"]);
    expect(marks.count).toBe(0);
  });
});
