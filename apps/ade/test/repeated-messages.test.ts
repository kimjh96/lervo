import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { repeatedMessages } from "../src/features/conversation/model/repeated-messages";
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
});
