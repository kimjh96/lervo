import type { ConversationItem, HostMessage } from "@lervo/session-host-contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RoomMembers } from "../src/features/conversation/model/room-members";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import { useConversationStore } from "../src/features/conversation/model/store";
import { settled } from "../src/features/conversation/model/window";
import type { SessionHost } from "../src/ports";

const SESSIONS = ["ses_arin", "ses_bora", "ses_cole"];

function reply(text: string, state: "streaming" | "complete" = "streaming"): ConversationItem {
  return { kind: "agent_message", itemId: "itm_1", createdAtMs: 1, state, text };
}

/** Three joined agents, each with a reply under way, and the frames their text waits for. */
async function joined() {
  const listeners = new Set<(message: HostMessage) => void>();
  const hear = (message: HostMessage) => {
    for (const listener of listeners) listener(message);
  };
  const client = {
    connection: "connected",
    post: async () => "req_0",
    request: async (build: () => { sessionId: string }) => ({
      kind: "conversation.page",
      requestId: "req_1",
      sessionId: build().sessionId,
      items: [reply("He")],
      hasEarlier: false,
      hasLater: false,
    }),
    send: async () => undefined,
    onMessage: (listener: typeof hear) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    onState: () => () => undefined,
  } as unknown as SessionHost;
  const frames: (() => void)[] = [];
  const room = new RoomMembers(
    client,
    "agt_lead",
    () => true,
    () => true,
    (run) => frames.push(run),
  );
  room.follow(SESSIONS.map((sessionId) => ({ agentId: `agt_${sessionId}`, sessionId })));
  await vi.waitFor(() => expect(shown()).toEqual(["He", "He", "He"]));
  let sequence = 1;
  return {
    room,
    frames,
    runFrames: () => {
      for (const run of frames.splice(0)) run();
    },
    grow: (sessionId: string, append: string, itemId = "itm_1") =>
      hear({
        kind: "conversation.delta",
        sessionId,
        sequence: (sequence += 1),
        itemId,
        append,
      }),
    append: (sessionId: string, item: ConversationItem) =>
      hear({
        kind: "conversation.appended",
        sessionId,
        sequence: (sequence += 1),
        items: [item],
      }),
  };
}

/** What each agent's reply shows. */
function shown(): (string | undefined)[] {
  const { members } = useRoomStore.getState();
  return SESSIONS.map((sessionId) => {
    const lane = members[sessionId];
    const item = lane === undefined ? undefined : settled(lane.window).items[0];
    return item?.kind === "agent_message" ? item.text : undefined;
  });
}

afterEach(() => {
  useRoomStore.setState({ members: {}, grownAt: {}, arrived: new Set() });
  useConversationStore.setState(useConversationStore.getInitialState());
});

describe("several joined agents writing at once", () => {
  it("shows a frame's text from all of them in one update", async () => {
    const { room, frames, runFrames, grow } = await joined();
    const updates = vi.fn();
    const unsubscribe = useRoomStore.subscribe(updates);
    for (const text of ["l", "lo"]) for (const sessionId of SESSIONS) grow(sessionId, text);
    expect(updates).not.toHaveBeenCalled();
    expect(frames).toHaveLength(1);
    runFrames();
    expect(updates).toHaveBeenCalledTimes(1);
    expect(shown()).toEqual(["Hello", "Hello", "Hello"]);
    unsubscribe();
    room.close();
  });

  it("names when each reply's text arrived, by its room ID", async () => {
    const { room, runFrames, grow } = await joined();
    const before = performance.now();
    grow("ses_bora", "llo");
    const after = performance.now();
    runFrames();
    const { grownAt } = useRoomStore.getState();
    expect(Object.keys(grownAt)).toEqual(["ses_bora:itm_1"]);
    expect(grownAt["ses_bora:itm_1"]).toBeGreaterThanOrEqual(before);
    expect(grownAt["ses_bora:itm_1"]).toBeLessThanOrEqual(after);
    room.close();
  });

  it("shows held text before the item that ends the reply, and never twice", async () => {
    const { room, runFrames, grow, append } = await joined();
    grow("ses_arin", "llo");
    grow("ses_bora", "llo");
    append("ses_arin", reply("Hello", "complete"));
    expect(shown()).toEqual(["Hello", "Hello", "He"]);
    runFrames();
    expect(shown()).toEqual(["Hello", "Hello", "He"]);
    room.close();
  });

  it("brings a reply that began without words with the first of them", async () => {
    const { room, runFrames, grow, append } = await joined();
    useConversationStore.setState({ sessionId: "ses_lead" });
    append("ses_bora", { ...reply(""), itemId: "itm_2" });
    expect([...useRoomStore.getState().arrived]).toEqual([]);
    grow("ses_bora", "Rea", "itm_2");
    runFrames();
    expect([...useRoomStore.getState().arrived]).toEqual(["ses_bora:itm_2"]);
    room.close();
  });

  it("brings no reply while the conversation still opens", async () => {
    const { room, runFrames, grow, append } = await joined();
    expect(useConversationStore.getState().sessionId).toBeNull();
    append("ses_bora", { ...reply(""), itemId: "itm_2" });
    grow("ses_bora", "Rea", "itm_2");
    runFrames();
    expect([...useRoomStore.getState().arrived]).toEqual([]);
    room.close();
  });

  it("adds nothing after the conversation closed", async () => {
    const { room, runFrames, grow } = await joined();
    grow("ses_arin", "llo");
    room.close();
    runFrames();
    expect(useRoomStore.getState()).toMatchObject({ members: {}, grownAt: {} });
  });
});
