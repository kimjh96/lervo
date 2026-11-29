import { afterEach, describe, expect, it } from "vitest";

import { useAgentStore } from "../src/features/agents/model";
import { RoomMembers } from "../src/features/conversation/model/room-members";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import { useWorkspaceStore } from "../src/features/workspaces";
import { type ApplicationCommands, RequestFailure, type SessionHost } from "../src/ports";

const member = { agentId: "agt_arin", sessionId: "ses_arin" };
const page = {
  kind: "conversation.page",
  requestId: "req_1",
  sessionId: "ses_arin",
  items: [],
  hasEarlier: false,
  hasLater: false,
};

/** A session host whose sessions run once `runs()` says so. */
function host(runs: (sessionId: string) => boolean): SessionHost & { attached: number } {
  const fake = {
    attached: 0,
    connection: "connected",
    async post(message: { sessionId: string }) {
      if (!runs(message.sessionId)) throw new RequestFailure("session_not_found");
      fake.attached += 1;
    },
    async request() {
      return page;
    },
    async send() {},
    onMessage: () => () => undefined,
    onState: () => () => undefined,
  };
  return fake as unknown as SessionHost & { attached: number };
}

/** A core whose `room.join` runs `join` and answers the session it names, or the member's. */
function commands(join: () => Promise<string | void>): ApplicationCommands & { joins: number } {
  const fake = {
    joins: 0,
    async run() {
      fake.joins += 1;
      return { sessionId: (await join()) ?? member.sessionId };
    },
  };
  return fake as unknown as ApplicationCommands & { joins: number };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  useWorkspaceStore.setState({ statuses: {} });
  useRoomStore.setState({ members: {} });
  useAgentStore.setState({ agents: [] });
});

describe("a joined agent's session in the open conversation", () => {
  it("attaches at once to a running session, without asking the core", async () => {
    const client = host(() => true);
    const core = commands(async () => {});
    new RoomMembers(client, core, "wsp_1", "agt_elio").follow(member);
    await settle();
    expect(client.attached).toBe(1);
    expect(core.joins).toBe(0);
    expect(useRoomStore.getState().members.ses_arin?.window.items).toEqual([]);
  });

  it("asks the core to reopen a stopped session and attaches once the host reports it", async () => {
    let started = false;
    const client = host(() => started);
    const core = commands(async () => {
      started = true;
      useWorkspaceStore.setState({ statuses: { ses_arin: "idle" } });
    });
    new RoomMembers(client, core, "wsp_1", "agt_elio", () => () => undefined).follow(member);
    await settle();
    await settle();
    expect(core.joins).toBe(1);
    expect(client.attached).toBe(1);
  });

  it("rejoins a stopped session whose index answered its page, rather than show it as running", async () => {
    let started = false;
    let attaches = 0;
    const client = {
      connection: "connected",
      // A current session host takes the attach quietly and answers the range from the index.
      async post() {
        attaches += 1;
      },
      async request() {
        return started ? page : { ...page, stored: true };
      },
      async send() {},
      onMessage: () => () => undefined,
      onState: () => () => undefined,
    } as unknown as SessionHost;
    const core = commands(async () => {
      started = true;
      useWorkspaceStore.setState({ statuses: { ses_arin: "idle" } });
    });
    new RoomMembers(client, core, "wsp_1", "agt_elio", () => () => undefined).follow(member);
    await settle();
    await settle();
    expect(core.joins).toBe(1);
    expect(attaches).toBe(2);
  });

  it("shows a room line when the session cannot reopen, never failing silently", async () => {
    const client = host(() => false);
    const core = commands(async () => {
      throw new RequestFailure("mention_target_inactive");
    });
    new RoomMembers(client, core, "wsp_1", "agt_elio").follow(member);
    await settle();
    await settle();
    expect(useRoomStore.getState().members.ses_arin?.window.items).toMatchObject([
      {
        kind: "lervo_notice",
        code: "room_rejoin_failed",
        parameters: { code: "mention_target_inactive" },
      },
    ]);
  });

  it("follows the new session the core reopens the agent with, in place of its stale lane", async () => {
    const client = host((sessionId) => sessionId === "ses_arin_new");
    const core = commands(async () => {
      useWorkspaceStore.setState({ statuses: { ses_arin_new: "idle" } });
      return "ses_arin_new";
    });
    const room = new RoomMembers(client, core, "wsp_1", "agt_elio", () => () => undefined);
    room.follow(member);
    await settle();
    await settle();
    expect(client.attached).toBe(1);
    expect(Object.keys(useRoomStore.getState().members)).toEqual(["ses_arin_new"]);
    expect(room.sessionOf("agt_arin")).toBe("ses_arin_new");
    // The listed session catching up with the core's answer changes nothing.
    room.follow({ agentId: "agt_arin", sessionId: "ses_arin_new" });
    expect(client.attached).toBe(1);
  });

  it("keeps one lane per agent when a turn joins the agent with a new session", async () => {
    const client = host(() => true);
    const room = new RoomMembers(
      client,
      commands(async () => {}),
      "wsp_1",
      "agt_elio",
    );
    room.follow(member);
    await settle();
    room.follow({ agentId: "agt_arin", sessionId: "ses_arin_turn" });
    await settle();
    expect(Object.keys(useRoomStore.getState().members)).toEqual(["ses_arin_turn"]);
    expect(room.sessionOf("agt_arin")).toBe("ses_arin_turn");
  });

  it("says by name when the agent has nothing to resume here, so a mention starts it again", async () => {
    useAgentStore.setState({
      agents: [{ agentId: "agt_arin", displayName: "Arin" }] as never,
    });
    const client = host(() => false);
    const core = commands(async () => {
      throw new RequestFailure("room_resume_unavailable");
    });
    new RoomMembers(client, core, "wsp_1", "agt_elio").follow(member);
    await settle();
    await settle();
    expect(useRoomStore.getState().members.ses_arin?.window.items).toMatchObject([
      { kind: "lervo_notice", code: "room_resume_unavailable", parameters: { agent: "Arin" } },
    ]);
  });
});
