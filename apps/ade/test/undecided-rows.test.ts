import type { ConversationItem } from "@lervo/session-host-contract";
import { describe, expect, it } from "vitest";

import { noticesOver } from "../src/features/conversation/model/notices-over";
import { repeatedMessages } from "../src/features/conversation/model/repeated-messages";
import { showsNothing } from "../src/features/conversation/model/shown-items";
import { turnEnds, undecidedLineFrom } from "../src/features/conversation/model/turns";
import { undecidedFrom } from "../src/features/conversation/model/undecided-rows";

const user = (itemId: string): ConversationItem => ({
  kind: "user_message",
  itemId,
  createdAtMs: 1,
  state: "complete",
  text: itemId,
});
const agent = (itemId: string, text: string): ConversationItem => ({
  kind: "agent_message",
  itemId,
  createdAtMs: 1,
  state: "complete",
  text,
});
const notice = (itemId: string, code: string): ConversationItem => ({
  kind: "lervo_notice",
  itemId,
  createdAtMs: 1,
  state: "complete",
  code,
  parameters: {},
});

/** How the row of `items[index]` shows among `items`: whether it shows, and its turn line. */
const rowOf = (items: readonly ConversationItem[], index: number) => {
  const over = new Set([...noticesOver(items), ...repeatedMessages(items)]);
  return { silent: showsNothing(items[index]!, over), line: turnEnds(items, true).has(index) };
};

/** A room's history: a teammate that sends its last words twice, and notices that end later. */
const history: readonly ConversationItem[] = [
  user("u1"),
  agent("a1", "Looking."),
  notice("e1", "turn_ended"),
  agent("t:m1", "Done, @Orin."),
  notice("t:n1", "turns_waiting"),
  agent("t:m2", "Done, @Orin."),
  notice("t:e1", "turn_ended"),
  notice("n2", "work_inactive"),
  agent("a2", "Next."),
  notice("n3", "work_inactive"),
  user("u2"),
  agent("a3", "Fixed."),
];

describe("the rows a window can show before its later page lands (Bora on #1678)", () => {
  it("shows no row that a later item still silences or ends", () => {
    for (let end = 1; end <= history.length; end += 1) {
      const window = history.slice(0, end);
      for (let index = 0; index < undecidedFrom(window); index += 1)
        expect(rowOf(window, index), `row ${index} of a window ending at ${end}`).toEqual(
          rowOf(history, index),
        );
    }
  });

  it("holds back a message a later copy repeats, which the turn line alone showed", () => {
    const window = history.slice(0, 4);
    // The lead's turn ended, so its line is decided and the turn line alone showed the teammate's
    // t:m1, which gave its space back below the reader once its copy t:m2 landed.
    expect(undecidedLineFrom(window)).toBe(4);
    expect(undecidedFrom(window)).toBe(3);
    expect(rowOf(window, 3).silent).toBe(false);
    expect(rowOf(history, 3).silent).toBe(true);
    // Once the owner writes again, nothing repeats it any more.
    expect(undecidedFrom([...window, user("u9")])).toBe(5);
  });

  it("holds back a notice a later item ends, and shows it once that item is in the window", () => {
    // "Messages wait" ends with the next item of its session; the owner's u2 already ended a1's turn.
    const waits = [user("u1"), agent("a1", "One."), user("u2"), notice("t:n1", "turns_waiting")];
    expect(undecidedFrom(waits)).toBe(3);
    expect(undecidedFrom([...waits, agent("t:m1", "Here."), user("u3")])).toBe(6);
    // Only the newest "no work records" line shows, so the newest waits for the next.
    const inactive = [user("u1"), notice("n1", "work_inactive"), user("u2")];
    expect(undecidedFrom(inactive)).toBe(1);
  });
});
