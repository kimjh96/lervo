import type { HostMessage } from "@lervo/session-host-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RoomMembers } from "../src/features/conversation/model/room-members";
import { stillOpens } from "../src/features/conversation/model/opening";
import { rowOf } from "../src/features/conversation/model/row-names";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import { useConversationStore } from "../src/features/conversation/model/store";
import { useWorkspaceStore } from "../src/features/workspaces";
import { RequestFailure, type SessionHost } from "../src/ports";

const member = { agentId: "agt_arin", sessionId: "ses_arin" };
/** The code the session host refuses a session with that it does not run. */
const NOT_RUNNING = "session_not_found";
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

type Message = { sessionId: string };

/** A session host in memory, with the attaches it took and `tell`, which sends a host message. */
type FakeHost = SessionHost & {
  attaches: Record<string, unknown>[];
  tell: (message: HostMessage) => void;
};

/**
 * A session host whose sessions run once `runs()` says so, and whose index answers a stopped
 * session's range with `stored`, or `range` when given. It refuses an attach to a session that
 * does not run with a message of its own, as the real one does.
 */
function host(
  runs: (sessionId: string) => boolean,
  range?: (sessionId: string) => Promise<unknown>,
): FakeHost {
  const listeners = new Set<(message: HostMessage) => void>();
  const tell: FakeHost["tell"] = (message) => {
    for (const listener of listeners) listener(message);
  };
  let posts = 0;
  const fake = {
    tell,
    attaches: [] as Record<string, unknown>[],
    connection: "connected",
    async post(built: Message | (() => Message)) {
      const message = typeof built === "function" ? built() : built;
      const requestId = `req_${(posts += 1)}`;
      if (runs(message.sessionId)) fake.attaches.push(message);
      else tell({ kind: "request.failed", requestId, code: NOT_RUNNING, parameters: {} });
      return requestId;
    },
    async request(build: () => Message) {
      const message = build();
      if (range !== undefined) return range(message.sessionId);
      return runs(message.sessionId) ? page : { ...page, items: [said], stored: true };
    },
    async send() {},
    onMessage: (listener: FakeHost["tell"]) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onState: () => () => undefined,
  };
  return fake as unknown as FakeHost;
}

/** The rooms a test opened: one left open goes on writing to the store the next test reads. */
const rooms: RoomMembers[] = [];

/**
 * The room of `client`, which knows `follows` unless told otherwise, on the clock `now` when given,
 * closed as the test ends.
 */
function roomOver(client: SessionHost, follows = true, now?: () => number): RoomMembers {
  const room = new RoomMembers(
    client,
    "agt_elio",
    () => follows,
    () => false,
    undefined,
    now,
  );
  rooms.push(room);
  return room;
}

const settle = async () => {
  for (let turn = 0; turn < 4; turn += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

// A row that arrived is forgotten a moment later (`forgetArrivals`), also once its test ended: it
// then took the arrival of a row that had the same name in the next one.
const timers = vi.spyOn(globalThis, "setTimeout");

afterEach(() => {
  for (const room of rooms.splice(0)) room.close();
  for (const { value } of timers.mock.results) clearTimeout(value as NodeJS.Timeout);
  timers.mockClear();
  useWorkspaceStore.setState({ statuses: {} });
  useRoomStore.setState(useRoomStore.getInitialState());
  useConversationStore.setState(useConversationStore.getInitialState());
});

describe("a joined agent's session in the open conversation", () => {
  it("follows a running session without keeping its provider running", async () => {
    const client = host(() => true);
    roomOver(client).follow([member]);
    await settle();
    expect(client.attaches).toMatchObject([{ sessionId: "ses_arin", follows: true }]);
    expect(useRoomStore.getState().members.ses_arin?.window.items).toEqual([]);
  });

  it("attaches as before to a session host that does not know `follows`", async () => {
    const client = host(() => true);
    roomOver(client, false).follow([member]);
    await settle();
    expect(client.attaches).toHaveLength(1);
    expect(client.attaches[0]).not.toHaveProperty("follows");
  });

  it("shows what a stopped session said without starting it, and follows it once a turn starts it (pli_37e01583)", async () => {
    let started = false;
    const client = host(() => started);
    roomOver(client).follow([member]);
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
    roomOver(client).follow([member]);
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
        throw new RequestFailure(NOT_RUNNING);
      },
    );
    roomOver(client).follow([member]);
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
    roomOver(client).follow([member]);
    await settle();
    expect(useRoomStore.getState().members.ses_arin?.window.items).toMatchObject([
      {
        kind: "lervo_notice",
        code: "room_rejoin_failed",
        parameters: { code: "index_unreadable" },
      },
    ]);
  });

  it("keeps each message's row when the session's index moved its items (Nari, pli_ba4d3486)", async () => {
    const line = (itemId: string, createdAtMs: number, text: string) => ({
      ...said,
      itemId,
      createdAtMs,
      text,
    });
    let items = [
      line("i0", 1000, "First."),
      line("i1", 7000, "Second."),
      line("i2", 9000, "Third."),
    ];
    const client = host(
      () => true,
      async () => ({ ...page, items }),
    );
    const members = new RoomMembers(
      client,
      null,
      () => false,
      () => false,
    );
    members.follow([member]);
    await settle();
    const rows = () =>
      new Map(
        (useRoomStore.getState().members[member.sessionId]?.window.items ?? []).map((item) => [
          "text" in item ? item.text : "",
          rowOf(item),
        ]),
      );
    const before = rows();
    // A start found a message the index lacked, so each later one has the next ID.
    items = [
      line("i0", 1000, "First."),
      line("i1", 1500, "Between."),
      line("i2", 7000, "Second."),
      line("i3", 9000, "Third."),
    ];
    client.tell({ kind: "session.resync_required", sessionId: member.sessionId });
    await settle();
    const after = rows();
    expect(before.size).toBe(3);
    expect([...before.keys()].map((text) => after.get(text))).toEqual([...before.values()]);
    expect([...before.values()]).not.toContain(after.get("Between."));
    expect(new Set(after.values()).size).toBe(4);
    members.close();
  });

  it("names the rows of a page that shares no place with the lane anew (Nari, pli_78c7a1bd)", async () => {
    let items = [{ ...said, itemId: "i5", createdAtMs: 5 }];
    const client = host(
      () => true,
      async () => ({ ...page, items }),
    );
    const members = new RoomMembers(
      client,
      null,
      () => false,
      () => false,
    );
    members.follow([member]);
    await settle();
    const row = () =>
      useRoomStore.getState().members[member.sessionId]?.window.items.map((item) => rowOf(item));
    const first = row();
    // More arrived than a page holds, and then the index came back shorter by more than that.
    for (const itemId of ["i250", "i5"]) {
      items = [{ ...said, itemId, createdAtMs: items[0]!.createdAtMs + 200 }];
      client.tell({ kind: "session.resync_required", sessionId: member.sessionId });
      await settle();
    }
    expect(row()).toHaveLength(1);
    expect(row()).not.toEqual(first);
    members.close();
  });

  it("keeps one lane per agent when a turn joins the agent with a new session", async () => {
    const client = host(() => true);
    const room = roomOver(client);
    room.follow([member]);
    await settle();
    room.follow([{ agentId: "agt_arin", sessionId: "ses_arin_turn" }]);
    await settle();
    expect(Object.keys(useRoomStore.getState().members)).toEqual(["ses_arin_turn"]);
    expect(room.sessionOf("agt_arin")).toBe("ses_arin_turn");
  });

  // Attaching repeats the reply a member was still writing, before its newest page: the lane showed
  // it as a live arrival though the conversation was only opening (pli_7a1de43e).
  it("lets only what a member says after its lane showed arrive", async () => {
    const appended = (itemId: string): HostMessage => ({
      kind: "conversation.appended",
      sessionId: "ses_arin",
      sequence: 1,
      items: [{ kind: "agent_message", itemId, createdAtMs: 1, state: "streaming", text: "On" }],
    });
    const running = host(() => true);
    const client: SessionHost = {
      ...running,
      async post(message) {
        running.tell(appended("itm_1"));
        return running.post(message);
      },
    };
    useConversationStore.setState({ sessionId: "ses_lead" });
    const arrived: string[] = [];
    const stop = useRoomStore.subscribe((state) => arrived.push(...state.arrived));
    const members = roomOver(client);
    members.follow([member]);
    await settle();
    expect(arrived).toEqual([]);
    running.tell(appended("itm_2"));
    expect([...useRoomStore.getState().arrived]).toEqual(["ses_arin:itm_2"]);
    stop();
    members.close();
  });

  // The message that starts a resting agent lands with the page its new attach reads: it took its
  // whole height in one frame, 422 px in the owner's window (pli_a08152fd).
  describe("the page read as a session starts in an open conversation", () => {
    const at = (createdAtMs: number) => ({ ...said, itemId: `itm_${createdAtMs}`, createdAtMs });
    const arrived = () => [...useRoomStore.getState().arrived];
    const reports = (status: "working" | "ended") =>
      useWorkspaceStore.setState({ statuses: { ses_arin: status } });

    /**
     * Follows one agent that rests, whose index holds one item, in a conversation that shows. The
     * page is asked for at 6 on the clock and answered at `answeredAt`.
     */
    async function resting(answeredAt = 6) {
      const stands = { runs: false, items: [at(5)], now: 6 };
      const running = host(
        () => stands.runs,
        async () => {
          stands.now = answeredAt;
          return { ...page, items: stands.items, stored: !stands.runs };
        },
      );
      const connection = { tell: (_: string) => {} };
      const client = {
        ...running,
        onState: (listener: (state: string) => void) => {
          connection.tell = listener;
          return () => undefined;
        },
      } as unknown as SessionHost;
      useConversationStore.setState({ sessionId: "ses_lead" });
      const room = roomOver(client, true, () => stands.now);
      room.follow([member]);
      await settle();
      return { stands, room, connection };
    }

    it("brings what was said since the lane's last item as arrivals", async () => {
      const { stands } = await resting();
      useRoomStore.setState({ arrived: new Set() });
      Object.assign(stands, { runs: true, items: [at(5), at(9)] });
      reports("working");
      await settle();
      expect(arrived()).toEqual(["ses_arin:itm_9"]);
    });

    it("brings what was said while its stored page was on its way", async () => {
      const { stands } = await resting(20);
      useRoomStore.setState({ arrived: new Set() });
      Object.assign(stands, { runs: true, items: [at(5), at(12)] });
      reports("working");
      await settle();
      expect(arrived()).toEqual(["ses_arin:itm_12"]);
    });

    it("restores the last words of a session never seen running, rebuilt later in time", async () => {
      const { stands } = await resting();
      useRoomStore.setState({ arrived: new Set() });
      Object.assign(stands, { runs: true, items: [at(5), at(6), at(12)] });
      reports("working");
      await settle();
      expect(arrived()).toEqual(["ses_arin:itm_12"]);
    });

    it("brings the first words of an agent that joins now, and none of its history", async () => {
      const client = host(
        () => true,
        async () => ({ ...page, items: [at(3), at(9)] }),
      );
      const shown = { items: [at(5)], hasEarlier: false, hasLater: false } as never;
      useConversationStore.setState({ sessionId: "ses_lead", window: shown });
      roomOver(client).follow([member]);
      await settle();
      expect(arrived()).toEqual(["ses_arin:itm_9"]);
    });

    describe("of an agent called for the first time", () => {
      const asked = { ...at(8), kind: "user_message", text: "Which one?" };
      const shown = () => useRoomStore.getState().members["ses_arin"]?.window.items;

      /** The lane shows empty, since the session was still starting; then it runs and answers. */
      async function answering() {
        const stands = { found: false };
        const read = {
          lands: (_: unknown) => {},
          fails: (_: unknown) => {},
          tells: (_: HostMessage) => {},
        };
        const client = host(
          () => stands.found,
          () =>
            stands.found
              ? new Promise((lands, fails) => Object.assign(read, { lands, fails }))
              : Promise.reject(new RequestFailure(NOT_RUNNING)),
        );
        useConversationStore.setState({ sessionId: "ses_lead" });
        roomOver(client).follow([member]);
        await settle();
        expect(shown()).toEqual([]);
        stands.found = true;
        reports("working");
        await settle();
        client.tell({
          kind: "conversation.appended",
          sessionId: "ses_arin",
          sequence: 1,
          items: [at(9)],
        } as unknown as HostMessage);
        expect(shown()).toEqual([]);
        read.tells = client.tell;
        return read;
      }

      it("shows the answer only with the question its session holds before it", async () => {
        const read = await answering();
        read.lands({ ...page, items: [asked, at(9)] });
        await settle();
        expect(shown()).toMatchObject([{ itemId: "itm_8" }, { itemId: "itm_9" }]);
      });

      it("waits on while its session is attached to and read once more", async () => {
        const read = await answering();
        const { fails, tells } = read;
        tells({ kind: "session.resync_required", sessionId: "ses_arin" } as HostMessage);
        fails(new RequestFailure("request_timeout"));
        await settle();
        expect(shown()).toEqual([]);
        read.lands({ ...page, items: [asked, at(9)] });
        await settle();
        expect(shown()).toMatchObject([{ itemId: "itm_8" }, { itemId: "itm_9" }]);
      });

      it("says nothing of a failed read while its session started again meanwhile", async () => {
        const read = await answering();
        reports("ended");
        reports("working");
        const said: unknown[] = [];
        const stop = useRoomStore.subscribe(() => said.push(...(shown() ?? [])));
        read.fails(new RequestFailure("request_timeout"));
        await settle();
        stop();
        expect(said).toEqual([]);
        read.lands({ ...page, items: [asked, at(9)] });
        await settle();
        expect(shown()).toMatchObject([{ itemId: "itm_8" }, { itemId: "itm_9" }]);
      });

      it("shows the answer after the line of a read that failed", async () => {
        const read = await answering();
        read.fails(new RequestFailure("request_timeout"));
        await settle();
        // Nothing reads the session of an agent that ended again, so what it said shows now.
        reports("ended");
        await settle();
        expect(shown()).toMatchObject([{ code: "room_rejoin_failed" }, { itemId: "itm_9" }]);
      });
    });

    it("marks the words of agents that join together only as their lanes show", async () => {
      const late = Promise.withResolvers<unknown>();
      const client = host(
        () => true,
        async (sessionId) =>
          sessionId === "ses_arin" ? { ...page, items: [at(9)] } : late.promise,
      );
      const shown = { items: [at(5)], hasEarlier: false, hasLater: false } as never;
      useConversationStore.setState({ sessionId: "ses_lead", window: shown });
      roomOver(client).follow([member, { agentId: "agt_noor", sessionId: "ses_noor" }]);
      await settle();
      expect(useRoomStore.getState().members).toEqual({});
      expect(arrived()).toEqual([]);
      late.resolve({ ...page, sessionId: "ses_noor", items: [at(10)] });
      await settle();
      expect(arrived().sort()).toEqual(["ses_arin:itm_9", "ses_noor:itm_10"]);
    });

    it("brings what a session that ended and started again said, and only that", async () => {
      const { stands } = await resting();
      Object.assign(stands, { runs: true, items: [at(5), at(9)] });
      reports("working");
      await settle();
      stands.now = 10;
      reports("ended");
      useRoomStore.setState({ arrived: new Set() });
      stands.items = [at(5), at(9), at(12)];
      reports("working");
      await settle();
      expect(arrived()).toEqual(["ses_arin:itm_12"]);
    });

    it("restores what a resting agent said while the connection was gone", async () => {
      const { stands, connection } = await resting();
      Object.assign(stands, { runs: true, items: [at(5), at(9)] });
      connection.tell("connected");
      await settle();
      expect(useRoomStore.getState().members["ses_arin"]?.window.items).toHaveLength(2);
      expect(arrived()).toEqual([]);
    });

    it("shows what starts while the conversation still opens as part of what opens", async () => {
      const { stands } = await resting();
      useRoomStore.setState({ naming: true });
      Object.assign(stands, { runs: true, items: [at(5), at(9)] });
      reports("working");
      await settle();
      expect(useRoomStore.getState().members["ses_arin"]?.window.items).toHaveLength(2);
      expect(arrived()).toEqual([]);
    });

    it("restores what a new connection brings without an arrival", async () => {
      const { stands, connection } = await resting();
      Object.assign(stands, { runs: true, items: [at(5), at(9)] });
      reports("working");
      await settle();
      useRoomStore.setState({ arrived: new Set() });
      stands.items = [at(5), at(9), at(12)];
      connection.tell("connected");
      await settle();
      expect(useRoomStore.getState().members["ses_arin"]?.window.items).toHaveLength(3);
      expect(arrived()).toEqual([]);
    });

    it("restores what an agent said that joined while the connection was gone", async () => {
      const { stands, room, connection } = await resting();
      connection.tell("connecting");
      Object.assign(stands, { runs: true, items: [at(7), at(8), at(12)], now: 10 });
      connection.tell("connected");
      room.follow([{ agentId: "agt_noor", sessionId: "ses_noor" }]);
      await settle();
      expect(useRoomStore.getState().members["ses_noor"]?.window.items).toHaveLength(3);
      expect(arrived()).toEqual(["ses_noor:itm_12"]);
    });

    it("restores the last words of an ended session that only its rebuilt index holds", async () => {
      const { stands } = await resting();
      Object.assign(stands, { runs: true, items: [at(5), at(7)] });
      reports("working");
      await settle();
      stands.now = 10;
      reports("ended");
      useRoomStore.setState({ arrived: new Set() });
      stands.items = [at(5), at(7), at(8), at(12)];
      reports("working");
      await settle();
      expect(arrived()).toEqual(["ses_arin:itm_12"]);
    });
  });

  it("shows the agents a conversation opens with in one update, a failed one included", async () => {
    let read = 0;
    const client = host(
      () => false,
      async () => {
        read += 1;
        if (read === 2) throw new RequestFailure("index_unreadable");
        return { ...page, items: [said], stored: true };
      },
    );
    const room = roomOver(client);
    // Each new value of the lanes builds the conversation's whole timeline again.
    const updates: number[] = [];
    const unsubscribe = useRoomStore.subscribe(({ members }, before) => {
      if (members !== before.members) updates.push(Object.keys(members).length);
    });
    room.follow(
      ["arin", "bora", "cole"].map((name) => ({
        agentId: `agt_${name}`,
        sessionId: `ses_${name}`,
      })),
    );
    await settle();
    unsubscribe();
    expect(updates).toEqual([3]);
  });

  // The lane waits for the others to show, and its session is attached to again meanwhile: what
  // the session said between the page and that attach is not known, so nothing joins the page.
  it("joins no item past a gap to a lane that was read and does not show yet", async () => {
    let reads = 0;
    const client = host(
      () => true,
      (sessionId) => {
        if (sessionId === member.sessionId) reads += 1;
        return sessionId === member.sessionId && reads === 1
          ? Promise.resolve({ ...page, items: [said] })
          : new Promise(() => undefined);
      },
    );
    const room = roomOver(client);
    room.follow([member, { agentId: "agt_bora", sessionId: "ses_bora" }]);
    await settle();
    expect(useRoomStore.getState().members).toEqual({});
    client.tell({ kind: "session.resync_required", sessionId: member.sessionId } as HostMessage);
    await settle();
    client.tell({
      kind: "conversation.appended",
      sessionId: member.sessionId,
      sequence: 9,
      items: [{ ...said, itemId: "itm_9" }],
    } as HostMessage);
    const lane = () => useRoomStore.getState().members[member.sessionId];
    await vi.waitFor(() => expect(lane()).toBeDefined());
    expect(lane()?.window.items.map((item) => item.itemId)).toEqual(["itm_1"]);
  });
});

// The pages of the agents that had joined landed one by one over the lead's rows and moved them, by
// up to 4,296 px in the owner's log (pli_36f9d5bb).
describe("a conversation that opens with the agents that had joined it", () => {
  const other = { agentId: "agt_beth", sessionId: "ses_beth" };
  /** A session host whose pages wait until a test lets each session's go. */
  const held = (fail: Record<string, string> = {}) => {
    const lands: Record<string, () => void> = {};
    const client = host(
      () => true,
      (sessionId) =>
        new Promise((resolve, reject) => {
          const code = fail[sessionId];
          lands[sessionId] = () =>
            code === undefined ? resolve({ ...page, sessionId }) : reject(new RequestFailure(code));
        }),
    );
    const land = async (sessionId: string) => {
      lands[sessionId]?.();
      await settle();
    };
    return { client, land };
  };
  const leadLands = () => useConversationStore.setState({ sessionId: "ses_lead" });
  const open = (client: SessionHost) => roomOver(client);

  it("opens once the lead's rows and every joined agent's are read", async () => {
    const { client, land } = held({ ses_beth: "index_unreadable" });
    const room = open(client);
    room.follow([member, other]);
    await settle();
    leadLands();
    expect(stillOpens()).toBe(true);
    await land("ses_arin");
    expect(stillOpens()).toBe(true);
    // A read that failed is over too: its room line opens with the rest.
    await land("ses_beth");
    expect(stillOpens()).toBe(false);
  });

  it("does not open before the lead's rows when the joined agents' are read first", async () => {
    const { client, land } = held();
    const room = open(client);
    room.follow([member]);
    await settle();
    await land("ses_arin");
    expect(stillOpens()).toBe(true);
    leadLands();
    expect(stillOpens()).toBe(false);
  });

  it("does not wait for an agent that joins once it is open", async () => {
    const { client } = held();
    const room = open(client);
    room.follow([]);
    leadLands();
    room.follow([member]);
    expect(stillOpens()).toBe(false);
  });

  it("does not wait for a lane that a newer session of its agent replaced", async () => {
    const { client } = held();
    const room = open(client);
    room.follow([member]);
    leadLands();
    room.follow([{ ...member, sessionId: "ses_arin_turn" }]);
    expect(stillOpens()).toBe(false);
  });

  it("shows at once that the open failed, and waits for nothing once closed", async () => {
    const error = { code: "request_timeout", process: null, step: "open" } as const;
    const { client } = held();
    const failed = open(client);
    failed.follow([member]);
    useConversationStore.setState({ error });
    expect(stillOpens()).toBe(false);
    failed.close();

    useConversationStore.setState({ error: null });
    const closed = open(client);
    closed.follow([member]);
    closed.close();
    expect(useRoomStore.getState().opening.size).toBe(0);
  });

  it("asks whether the host knows `follows` as the attach leaves", async () => {
    let knows = false;
    let leave = () => {};
    const client = {
      ...host(() => true),
      post: (build: () => Message) =>
        new Promise<string>((resolve) => {
          leave = () => {
            sent.push(build());
            resolve("req_1");
          };
        }),
    } as unknown as SessionHost;
    const sent: Message[] = [];
    const room = new RoomMembers(
      client,
      "agt_elio",
      () => knows,
      () => false,
    );
    room.follow([member]);
    knows = true;
    leave();
    await settle();
    expect(sent).toMatchObject([{ follows: true }]);
  });
});
