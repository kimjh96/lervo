import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { repeatedMessages } from "../src/features/conversation/model/repeated-messages";
import { roomView } from "../src/features/conversation/model/room";
import { showsNothing } from "../src/features/conversation/model/shown-items";

const user = (id: string): ConversationItem => ({
  kind: "user_message",
  itemId: id,
  createdAtMs: 1,
  state: "complete",
  text: id,
});
const agent = (id: string, text: string, state: "complete" | "streaming" = "complete") =>
  ({ kind: "agent_message", itemId: id, createdAtMs: 1, state, text }) as ConversationItem;
const tool = (id: string) =>
  ({
    kind: "tool_activity",
    itemId: id,
    createdAtMs: 1,
    state: "complete",
    tool: { name: "Bash", status: "succeeded", calls: 1 },
  }) as ConversationItem;

describe("messages a later copy repeats (pli_fa6680b3)", () => {
  it("shows a turn's end once when the Stop hook held it and the agent sent it again", () => {
    // The hook held "Done, @Orin." because the mention called nobody; the agent handed the work
    // over and sent the same words again.
    const items = [
      user("u1"),
      agent("a1", "Done, @Orin.\n"),
      tool("t1"),
      agent("a2", "Done, @Orin."),
    ];
    const repeated = repeatedMessages(items);
    expect([...repeated]).toEqual(["a1"]);
    expect(showsNothing(items[1]!, repeated)).toBe(true);
    expect(showsNothing(items[3]!, repeated)).toBe(false);
  });

  it("keeps the same words in another turn, another session, or while still written", () => {
    expect(
      repeatedMessages([user("u1"), agent("a1", "OK"), user("u2"), agent("a2", "OK")]).size,
    ).toBe(0);
    expect(repeatedMessages([user("u1"), agent("s1:a1", "OK"), agent("s2:a2", "OK")]).size).toBe(0);
    expect(
      repeatedMessages([user("u1"), agent("a1", "OK"), agent("a2", "OK", "streaming")]).size,
    ).toBe(0);
    expect(repeatedMessages([user("u1"), agent("a1", "One"), agent("a2", "Two")]).size).toBe(0);
  });

  it("starts a teammate's words over at each delivered turn or turn end (Orin, #1205)", () => {
    const peer = (id: string) =>
      ({
        kind: "peer_message",
        itemId: id,
        createdAtMs: 1,
        state: "complete",
        from: "Yuna",
        text: "Review it.",
      }) as ConversationItem;
    const ended = (id: string) =>
      ({
        kind: "lervo_notice",
        itemId: id,
        createdAtMs: 1,
        state: "complete",
        code: "turn_ended",
        parameters: {},
      }) as ConversationItem;
    // A teammate's session holds no copy of the owner's message, so its turns start with the
    // message its turn delivered, and the same reply in a later turn stays.
    const delivered = [
      peer("s:p1"),
      agent("s:a1", "Approved."),
      peer("s:p2"),
      agent("s:a2", "Approved."),
    ];
    expect(repeatedMessages(delivered).size).toBe(0);
    const marked = [agent("s:a1", "Approved."), ended("s:e1"), agent("s:a2", "Approved.")];
    expect(repeatedMessages(marked).size).toBe(0);
    // The owner writing starts every session's words over.
    expect(repeatedMessages([agent("s:a1", "OK"), user("u1"), agent("s:a2", "OK")]).size).toBe(0);
  });

  it("keeps a teammate's same words in two turns of a room's timeline (Orin, #1205)", () => {
    const window = (items: ConversationItem[]) => ({ items, hasEarlier: false, hasLater: false });
    const mark = (id: string, at: number) =>
      ({
        kind: "lervo_notice",
        itemId: id,
        createdAtMs: at,
        state: "complete",
        code: "turn_ended",
        parameters: {},
      }) as ConversationItem;
    const delivered = (id: string, at: number) =>
      ({
        kind: "peer_message",
        itemId: id,
        createdAtMs: at,
        state: "complete",
        from: "Ciel",
        text: "Review it.",
      }) as ConversationItem;
    const at = (entry: ConversationItem, ms: number) => ({ ...entry, createdAtMs: ms });
    // The room drops the delivered messages that start the teammate's turns, so its words start
    // over at the session host's turn_ended mark (#1194), which this pull request merges after.
    const member = {
      agentId: "agt_arin",
      sessionId: "ses_arin",
      window: window([
        delivered("p1", 1_000),
        at(agent("b1", "Approved."), 2_000),
        mark("e1", 2_100),
        delivered("p2", 5_000),
        at(agent("b2", "Approved."), 6_000),
        mark("e2", 6_100),
      ]),
    };
    const items = roomView(window([at(user("u1"), 500)]), "agt_ciel", [member]).window.items;
    expect(items.some((entry) => entry.kind === "peer_message")).toBe(false);
    expect(repeatedMessages(items).size).toBe(0);
  });
});
