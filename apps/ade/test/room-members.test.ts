import type { HostMessage } from "@lervo/session-host-contract";
import { afterEach, describe, expect, it } from "vitest";

import { RoomMembers } from "../src/features/conversation/model/room-members";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import { useWorkspaceStore } from "../src/features/workspaces";
import { RequestFailure, type SessionHost } from "../src/ports";

const member = { agentId: "agt_arin", sessionId: "ses_arin" };
const page = {
  kind: "conversation.page",
  requestId: "req_1",
  sessionId: "ses_arin",
  items: [],
  hasEarlier: false,
  hasLater: false,
};
const said = {
  kind: "agent_message",
  itemId: "itm_1",
  createdAtMs: 1,
  state: "complete",
  text: "Done.",
};

/**
 * A session host whose sessions run once `runs()` says so, and whose index answers a stopped
 * session's range with `stored`, or `range()` when given.
 */
function host(
  runs: (sessionId: string) => boolean,
  range?: () => Promise<unknown>,
): SessionHost & { attaches: Record<string, unknown>[] } {
  const fake = {
    attaches: [] as Record<string, unknown>[],
    connection: "connected",
    async post(message: { sessionId: string }) {
      if (!runs(message.sessionId)) throw new RequestFailure("session_not_found");
      fake.attaches.push(message);
    },
    async request(build: () => { sessionId: string }) {
      const message = build();
      if (range !== undefined) return range();
      return runs(message.sessionId) ? page : { ...page, items: [said], stored: true };
    },
    async send() {},
    onMessage: () => () => undefined,
    onState: () => () => undefined,
  };
  return fake as unknown as SessionHost & { attaches: Record<string, unknown>[] };
}

const settle = async () => {
  for (let turn = 0; turn < 4; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

afterEach(() => {
  useWorkspaceStore.setState({ statuses: {} });
  useRoomStore.setState({ members: {} });
});

describe("a joined agent's session in the open conversation", () => {
  it("follows a running session without keeping its provider running", async () => {
    const client = host(() => true);
    new RoomMembers(client, "agt_elio", true, () => false).follow(member);
    await settle();
    expect(client.attaches).toMatchObject([{ sessionId: "ses_arin", follows: true }]);
    expect(useRoomStore.getState().members.ses_arin?.window.items).toEqual([]);
  });

  it("attaches as before to a session host that does not know `follows`", async () => {
    const client = host(() => true);
    new RoomMembers(client, "agt_elio", false, () => false).follow(member);
    await settle();
    expect(client.attaches).toHaveLength(1);
    expect(client.attaches[0]).not.toHaveProperty("follows");
  });

  it("shows what a stopped session said without starting it, and follows it once a turn starts it (pli_37e01583)", async () => {
    let started = false;
    const client = host(() => started);
    new RoomMembers(client, "agt_elio", true, () => false).follow(member);
    await settle();
    // Opening the conversation asks the core for nothing, so no agent starts.
    expect(client.attaches).toEqual([]);
    expect(useRoomStore.getState().members.ses_arin?.window.items).toMatchObject([
      { itemId: "itm_1" },
    ]);
    started = true;
    useWorkspaceStore.setState({ statuses: { ses_arin: "working" } });
    await settle();
    expect(client.attaches).toHaveLength(1);
    // A status change of a session it already follows attaches nothing again.
    useWorkspaceStore.setState({ statuses: { ses_arin: "idle" } });
    await settle();
    expect(client.attaches).toHaveLength(1);
  });

  it("follows a session again after it rested and stopped and a turn started it once more", async () => {
    let runs = true;
    const client = host(() => runs);
    useWorkspaceStore.setState({ statuses: { ses_arin: "idle" } });
    new RoomMembers(client, "agt_elio", true, () => false).follow(member);
    await settle();
    runs = false;
    useWorkspaceStore.setState({ statuses: { ses_arin: "ended" } });
    await settle();
    runs = true;
    useWorkspaceStore.setState({ statuses: { ses_arin: "starting" } });
    await settle();
    expect(client.attaches).toHaveLength(2);
  });

  it("shows an empty lane for a session that never ran, which left nothing to show", async () => {
    const client = host(
      () => false,
      async () => {
        throw new RequestFailure("session_not_found");
      },
    );
    new RoomMembers(client, "agt_elio", true, () => false).follow(member);
    await settle();
    expect(useRoomStore.getState().members.ses_arin?.window.items).toEqual([]);
  });

  it("shows a room line when the conversation cannot be read, never failing silently", async () => {
    const client = host(
      () => false,
      async () => {
        throw new RequestFailure("index_unreadable");
      },
    );
    new RoomMembers(client, "agt_elio", true, () => false).follow(member);
    await settle();
    expect(useRoomStore.getState().members.ses_arin?.window.items).toMatchObject([
      {
        kind: "lervo_notice",
        code: "room_rejoin_failed",
        parameters: { code: "index_unreadable" },
      },
    ]);
  });

  it("keeps one lane per agent when a turn joins the agent with a new session", async () => {
    const client = host(() => true);
    const room = new RoomMembers(client, "agt_elio", true, () => false);
    room.follow(member);
    await settle();
    room.follow({ agentId: "agt_arin", sessionId: "ses_arin_turn" });
    await settle();
    expect(Object.keys(useRoomStore.getState().members)).toEqual(["ses_arin_turn"]);
    expect(room.sessionOf("agt_arin")).toBe("ses_arin_turn");
  });

  // Attaching repeats the reply a member was still writing, before its newest page: the lane showed
  // it as a live arrival though the conversation was only opening (pli_7a1de43e).
  it("lets only what a member says after its lane showed arrive", async () => {
    let receive: (message: HostMessage) => void = () => undefined;
    const appended = (itemId: string): HostMessage => ({
      kind: "conversation.appended",
      sessionId: "ses_arin",
      sequence: 1,
      items: [{ kind: "agent_message", itemId, createdAtMs: 1, state: "streaming", text: "On" }],
    });
    const client = {
      ...host(() => true),
      async post() {
        receive(appended("itm_1"));
      },
      onMessage: (listener: typeof receive) => {
        receive = listener;
        return () => undefined;
      },
    } as unknown as SessionHost;
    const arrived: string[] = [];
    const stop = useRoomStore.subscribe((state) => arrived.push(...state.arrived));
    const members = new RoomMembers(client, "agt_elio", true);
    members.follow(member);
    await settle();
    expect(arrived).toEqual([]);
    receive(appended("itm_2"));
    expect([...useRoomStore.getState().arrived]).toEqual(["ses_arin:itm_2"]);
    stop();
    members.close();
  });
});
