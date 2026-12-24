import type { ConversationItem, HostMessage } from "@lervo/session-host-contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ConversationController } from "../src/features/conversation/model/controller";
import { RecentWindows } from "../src/features/conversation/model/recent";
import { RoomMembers } from "../src/features/conversation/model/room-members";
import { stillOpens } from "../src/features/conversation/model/opening";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import { useConversationStore } from "../src/features/conversation/model/store";
import { useWorkspaceStore } from "../src/features/workspaces";
import { type ConnectionState, RequestFailure, type SessionHost } from "../src/ports";

const item = (
  position: number,
  state: "streaming" | "complete" = "complete",
): ConversationItem => ({
  kind: "agent_message",
  itemId: `i${position}`,
  createdAtMs: position,
  state,
  text: `item ${position}`,
});
const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => item(from + index));
const ids = (items: readonly { itemId: string }[] = []) => items.map((entry) => entry.itemId);
const settle = async () => {
  for (let turn = 0; turn < 8; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

/**
 * A session host whose sessions all hold `from` to `to`, and whose attach repeats the item still
 * growing, `to`, while `grows`, as the session host does.
 */
function sessionHost() {
  const heard = new Set<(message: HostMessage) => void>();
  const states = new Set<(state: ConnectionState) => void>();
  const attached = new Set<string>();
  /** Sends an item to a client attached to the session, as the session host does. */
  const says = (sessionId: string, position: number, state?: "streaming") => {
    if (!attached.has(sessionId)) return;
    for (const listener of heard)
      listener({
        kind: "conversation.appended",
        sessionId,
        sequence: position,
        items: [item(position, state)],
      });
  };
  const fake = {
    from: 1,
    to: 2,
    grows: false,
    /** The code the next reads fail with. */
    refuses: null as string | null,
    connection: "connected" as ConnectionState,
    asked: [] as string[],
    /** Settles once the pages asked for meanwhile may be answered. */
    held: Promise.resolve(),
    async post(built: { sessionId: string } | (() => { sessionId: string })) {
      const { sessionId } = typeof built === "function" ? built() : built;
      fake.asked.push(sessionId);
      attached.add(sessionId);
      if (fake.grows) says(sessionId, fake.to, "streaming");
    },
    async request(built: unknown) {
      const { sessionId } = (typeof built === "function" ? built() : built) as {
        sessionId: string;
      };
      const { held } = fake;
      await held;
      if (fake.refuses !== null) throw new RequestFailure(fake.refuses);
      return {
        kind: "conversation.page",
        requestId: "req_1",
        sessionId,
        items: range(fake.from, fake.to),
        hasEarlier: fake.from > 1,
        hasLater: false,
      };
    },
    async send() {},
    onMessage: (listener: (message: HostMessage) => void) => {
      heard.add(listener);
      return () => heard.delete(listener);
    },
    onState: (listener: (state: ConnectionState) => void) => {
      states.add(listener);
      return () => states.delete(listener);
    },
  };
  const connection = (state: ConnectionState) => {
    fake.connection = state;
    attached.clear();
    for (const listener of states) listener(state);
  };
  /** Ends the attach of a client that fell behind, which hears nothing until it attaches again. */
  const resync = (sessionId: string) => {
    attached.delete(sessionId);
    for (const listener of heard) listener({ kind: "session.resync_required", sessionId });
  };
  /** Holds every page asked for from now on until the returned function runs. */
  const holds = () => {
    let free = () => {};
    fake.held = new Promise<void>((resolve) => (free = resolve));
    return () => {
      fake.held = Promise.resolve();
      free();
    };
  };
  return { fake, client: fake as unknown as SessionHost, says, connection, resync, holds };
}

const lead = (client: SessionHost, recent = new RecentWindows()) =>
  new ConversationController(
    client,
    { workspaceId: "wsp_1", sessionId: "ses_lead", pagesNameSequence: () => false },
    (run) => run(),
    recent,
  );
const follow = (client: SessionHost) => {
  const room = new RoomMembers(
    client,
    "agt_lead",
    () => true,
    () => false,
  );
  room.follow([{ agentId: "agt_arin", sessionId: "ses_arin" }]);
  return room;
};
const lane = () => useRoomStore.getState().members.ses_arin?.window.items;

let closing: { close: () => void }[] = [];
const opened = <T extends { close: () => void }>(value: T): T => {
  closing.push(value);
  return value;
};
beforeEach(() => {
  useRoomStore.setState(useRoomStore.getInitialState());
  useConversationStore.setState(useConversationStore.getInitialState());
  useWorkspaceStore.setState({ statuses: {} });
});
afterEach(() => {
  for (const value of closing) value.close();
  closing = [];
});

// An attach repeats only the item still growing. It joined the rows shown before, so the items
// said in between were missing until the conversation was opened again.
describe("a conversation whose session is attached to again", () => {
  it("never joins the reply still growing to rows it does not follow", async () => {
    const { fake, client, connection } = sessionHost();
    await opened(lead(client)).open();
    const shown: string[][] = [];
    const stop = useConversationStore.subscribe(({ window }) => shown.push(ids(window.items)));
    Object.assign(fake, { to: 9, grows: true });
    connection("connected");
    await settle();
    stop();
    expect(shown.at(-1)).toEqual(ids(range(1, 9)));
    expect(shown.filter((window) => window.includes("i9") && !window.includes("i3"))).toEqual([]);
    expect(useConversationStore.getState().window.hasLater).toBe(false);
  });

  /** Shows the rows of the last visit, i1 and i2, under the failure of an open that read no page. */
  async function failedOverLastRows() {
    const host = sessionHost();
    const recent = new RecentWindows();
    const before = lead(host.client, recent);
    await before.open();
    before.close();
    Object.assign(host.fake, { to: 9, grows: true, refuses: "request_timeout" });
    await opened(lead(host.client, recent)).open();
    host.fake.refuses = null;
    return host;
  }

  it("says more exists later when its newest page could not be read, and fills it on the next", async () => {
    const { says } = await failedOverLastRows();
    const failed = useConversationStore.getState();
    expect(failed.error?.code).toBe("request_timeout");
    expect(ids(failed.window.items)).toEqual(["i1", "i2"]);
    expect(failed.window.hasLater).toBe(true);
    says("ses_lead", 10);
    await settle();
    const { window, error } = useConversationStore.getState();
    expect(error).toBeNull();
    expect(ids(window.items)).toEqual(ids(range(1, 9)));
  });

  it("keeps the rows of the last visit that the page no longer holds", async () => {
    const { fake, says } = await failedOverLastRows();
    fake.from = 2;
    says("ses_lead", 10);
    await settle();
    expect(ids(useConversationStore.getState().window.items)).toEqual(ids(range(1, 9)));
  });

  it("lets nothing the lead says arrive while a joined agent's page is still read", async () => {
    const { client, says } = sessionHost();
    await opened(lead(client)).open();
    useRoomStore.setState({ opening: new Set(["ses_arin"]) });
    says("ses_lead", 3);
    expect(useConversationStore.getState().arrived.size).toBe(0);
    useRoomStore.setState({ opening: new Set() });
    says("ses_lead", 4);
    expect([...useConversationStore.getState().arrived]).toEqual(["i4"]);
  });
});

describe("a joined agent's lane across connections", () => {
  it("lets nothing the agent says arrive while the lead's page is still read", async () => {
    const { client, says } = sessionHost();
    opened(follow(client));
    await settle();
    says("ses_arin", 3);
    expect(ids(lane())).toEqual(["i1", "i2", "i3"]);
    expect(useRoomStore.getState().arrived.size).toBe(0);
    useConversationStore.setState({ sessionId: "ses_lead" });
    says("ses_arin", 4);
    expect([...useRoomStore.getState().arrived]).toEqual(["ses_arin:i4"]);
  });

  // Followed before the session host connected, a stopped member kept its failure line for good.
  it("asks nothing before the session host connects, and opens with its rows once it does", async () => {
    const { fake, client, connection } = sessionHost();
    connection("unavailable");
    opened(follow(client));
    useConversationStore.setState({
      error: { code: "session_host_unavailable", process: null, step: "open" },
    });
    await settle();
    expect(fake.asked).toEqual([]);
    expect(lane()).toBeUndefined();
    // The failure shows meanwhile; the lead that recovers first still waits for the agent's rows.
    expect(stillOpens()).toBe(false);
    connection("connected");
    useConversationStore.setState({ sessionId: "ses_lead", error: null });
    expect(stillOpens()).toBe(true);
    await settle();
    expect(stillOpens()).toBe(false);
    expect(ids(lane())).toEqual(["i1", "i2"]);
  });

  it("keeps rows shown under a failure shown once the lead recovers", () => {
    const { client, connection } = sessionHost();
    connection("unavailable");
    opened(follow(client));
    useConversationStore.setState({
      sessionId: "ses_lead",
      error: { code: "session_host_unavailable", process: null, step: "reconnect" },
    });
    useConversationStore.setState({ error: null });
    expect(stillOpens()).toBe(false);
  });

  // An attach ends with its connection, so after a reconnect the agent's items stopped coming.
  it("attaches again on each connection, and joins no item the lane's rows do not reach", async () => {
    const { fake, client, connection } = sessionHost();
    useConversationStore.setState({ sessionId: "ses_lead" });
    opened(follow(client));
    await settle();
    const shown: string[][] = [];
    const arrived: string[] = [];
    const stop = useRoomStore.subscribe((state) => {
      shown.push(ids(state.members.ses_arin?.window.items));
      arrived.push(...state.arrived);
    });
    connection("reconnecting");
    Object.assign(fake, { to: 9, grows: true });
    connection("connected");
    await settle();
    stop();
    expect(fake.asked).toEqual(["ses_arin", "ses_arin"]);
    expect(shown.at(-1)).toEqual(ids(range(1, 9)));
    expect(shown.filter((window) => window.includes("i9") && !window.includes("i3"))).toEqual([]);
    expect(arrived).toEqual([]);
  });

  it("says under the lane's rows that reading them again failed", async () => {
    const { fake, client, connection } = sessionHost();
    opened(follow(client));
    await settle();
    Object.assign(fake, { to: 9, grows: true, refuses: "request_timeout" });
    connection("connected");
    await settle();
    expect(ids(lane())).toEqual(["i1", "i2", "rejoin-failed-i2"]);
    fake.refuses = null;
    connection("connected");
    await settle();
    expect(ids(lane())).toEqual(ids(range(1, 9)));
  });

  // The resync was dropped while a page was read, so the lane heard nothing more and said nothing.
  it("attaches once more after a read during which the session host ended its attach", async () => {
    const { fake, client, says, resync, holds } = sessionHost();
    const free = holds();
    opened(follow(client));
    await settle();
    resync("ses_arin");
    resync("ses_arin");
    free();
    await settle();
    expect(fake.asked).toEqual(["ses_arin", "ses_arin"]);
    says("ses_arin", 3);
    expect(ids(lane())).toEqual(["i1", "i2", "i3"]);
  });

  it("shows no failure for a read that is followed by another at once", async () => {
    const { fake, client, resync, holds } = sessionHost();
    opened(follow(client));
    await settle();
    const lines: string[] = [];
    const stop = useRoomStore.subscribe(({ members }) =>
      lines.push(...ids(members.ses_arin?.window.items).filter((id) => id.startsWith("rejoin"))),
    );
    const free = holds();
    resync("ses_arin");
    await settle();
    resync("ses_arin");
    fake.refuses = "request_timeout";
    const post = fake.post.bind(fake);
    fake.post = async (built) => {
      fake.refuses = null;
      await post(built);
    };
    free();
    await settle();
    stop();
    expect(lines).toEqual([]);
    expect(ids(lane())).toEqual(["i1", "i2"]);
  });

  // One line stood for every failure, so a second gap had none where its items were missing.
  it("says at each gap that the items there could not be read", async () => {
    const { fake, client, says, connection } = sessionHost();
    opened(follow(client));
    await settle();
    fake.refuses = "request_timeout";
    connection("connected");
    await settle();
    says("ses_arin", 5);
    connection("connected");
    await settle();
    says("ses_arin", 8);
    expect(ids(lane())).toEqual(["i1", "i2", "rejoin-failed-i2", "i5", "rejoin-failed-i5", "i8"]);
  });

  it("keeps one line for a gap whose read fails again, with its last code", async () => {
    const { fake, client, says, connection } = sessionHost();
    opened(follow(client));
    await settle();
    fake.refuses = "request_timeout";
    connection("connected");
    await settle();
    says("ses_arin", 5);
    fake.refuses = "index_unreadable";
    // The lane still hears its items, so a status only has it read again.
    useWorkspaceStore.setState({ statuses: { ses_arin: "working" } });
    await settle();
    expect(fake.asked).toHaveLength(2);
    expect(ids(lane())).toEqual(["i1", "i2", "rejoin-failed-i2", "i5"]);
    expect(lane()?.[2]).toMatchObject({ parameters: { code: "index_unreadable" } });
  });

  it("says before what a lane first hears that the items before it could not be read", async () => {
    const { fake, client } = sessionHost();
    Object.assign(fake, { to: 9, grows: true, refuses: "request_timeout" });
    opened(follow(client));
    await settle();
    expect(ids(lane())).toEqual(["rejoin-failed", "i9"]);
    expect(lane()?.[0]?.createdAtMs).toBe(9);
  });
});
