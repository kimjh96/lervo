import type { ConversationItem } from "@lervo/session-host-contract";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemberLanes } from "../src/features/conversation/model/member-lanes";
import { useRoomStore } from "../src/features/conversation/model/room-store";
import { applyAppended, settled } from "../src/features/conversation/model/window";

const SESSIONS = ["ses_arin", "ses_bora", "ses_cole"];

function reply(text: string): ConversationItem {
  return { kind: "agent_message", itemId: "itm_1", createdAtMs: 1, state: "streaming", text };
}

/** The lanes of a conversation that opens with every session's first page still being read. */
function opening() {
  const lanes = new MemberLanes();
  for (const sessionId of SESSIONS) lanes.expect(sessionId);
  const updates = vi.fn();
  unsubscribe = useRoomStore.subscribe(updates);
  return {
    lanes,
    updates,
    land: (sessionId: string) => {
      lanes.read(sessionId);
      say(lanes, sessionId, "He");
    },
  };
}

function say(lanes: MemberLanes, sessionId: string, text: string): void {
  lanes.update({ agentId: `agt_${sessionId}`, sessionId }, (lane) => ({
    ...lane,
    window: applyAppended(lane.window, [reply(text)]),
  }));
}

/** What each lane the conversation shows says, by session. */
function shown(): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.values(useRoomStore.getState().members).map((lane) => {
      const item = settled(lane.window).items[0];
      return [lane.sessionId, item?.kind === "agent_message" ? item.text : undefined];
    }),
  );
}

let unsubscribe: () => void = () => undefined;

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  unsubscribe();
  vi.useRealTimers();
  useRoomStore.setState({ members: {}, grownAt: {}, arrived: new Set() });
});

describe("the joined agents' lanes as a conversation opens", () => {
  it("shows them all in one update once the last was read (pli_6e4f7888)", () => {
    const { updates, land } = opening();
    land("ses_arin");
    land("ses_bora");
    expect(updates).not.toHaveBeenCalled();
    land("ses_cole");
    expect(updates).toHaveBeenCalledTimes(1);
    expect(shown()).toEqual({ ses_arin: "He", ses_bora: "He", ses_cole: "He" });
    vi.runAllTimers();
    expect(updates).toHaveBeenCalledTimes(1);
  });

  it("shows what was read when one agent answers late, and the late one as it lands", () => {
    const { updates, land } = opening();
    land("ses_arin");
    land("ses_bora");
    vi.advanceTimersByTime(299);
    expect(shown()).toEqual({});
    vi.advanceTimersByTime(1);
    expect(shown()).toEqual({ ses_arin: "He", ses_bora: "He" });
    land("ses_cole");
    expect(shown()).toEqual({ ses_arin: "He", ses_bora: "He", ses_cole: "He" });
    expect(updates).toHaveBeenCalledTimes(2);
  });

  it("keeps text that streams into a lane that waits, and shows it with the lane", () => {
    const { lanes, updates, land } = opening();
    land("ses_arin");
    lanes.grow(new Map([["ses_arin:itm_1", "llo"]]), new Map([["ses_arin:itm_1", 1]]));
    expect(updates).not.toHaveBeenCalled();
    land("ses_bora");
    land("ses_cole");
    expect(shown()).toEqual({ ses_arin: "Hello", ses_bora: "He", ses_cole: "He" });
  });

  it("never holds back a lane that shows while a later agent's is read", () => {
    const { lanes, land } = opening();
    for (const sessionId of SESSIONS) land(sessionId);
    lanes.expect("ses_dana");
    say(lanes, "ses_arin", "Hello");
    expect(shown().ses_arin).toBe("Hello");
    lanes.grow(new Map([["ses_bora:itm_1", "llo"]]), new Map([["ses_bora:itm_1", 1]]));
    expect(shown().ses_bora).toBe("Hello");
  });

  it("shows what a lane heard only once its page is read, however long that takes", () => {
    const { lanes, land } = opening();
    say(lanes, "ses_arin", "Answer");
    lanes.arrive("ses_arin", ["itm_1"]);
    land("ses_bora");
    vi.advanceTimersByTime(1000);
    expect(shown()).toEqual({ ses_bora: "He" });
    expect(useRoomStore.getState().arrived.size).toBe(0);
    land("ses_arin");
    land("ses_cole");
    expect(shown()).toEqual({ ses_arin: "He", ses_bora: "He", ses_cole: "He" });
    expect([...useRoomStore.getState().arrived]).toEqual(["ses_arin:itm_1"]);
  });

  it("keeps a lane that shows no line as it is while its page is read", () => {
    const { lanes } = opening();
    for (const sessionId of SESSIONS) lanes.read(sessionId);
    lanes.update({ agentId: "agt_ses_arin", sessionId: "ses_arin" }, (lane) => lane);
    lanes.expect("ses_arin");
    say(lanes, "ses_arin", "An");
    lanes.grow(new Map([["ses_arin:itm_1", "swer"]]), new Map([["ses_arin:itm_1", 1]]));
    vi.runAllTimers();
    expect(shown()).toEqual({ ses_arin: undefined });
    lanes.read("ses_arin");
    say(lanes, "ses_arin", "Answer");
    expect(shown()).toEqual({ ses_arin: "Answer" });
  });

  it("shows nothing after the conversation closed", () => {
    const { lanes, updates, land } = opening();
    land("ses_arin");
    lanes.close();
    vi.runAllTimers();
    expect(updates).not.toHaveBeenCalled();
  });
});
